---
date: "2026-12-08"
tags: ["Kotlin", "Swift", "Android", "iOS", "Concurrency"]
excerpt: "A side-by-side reference on concurrency for mobile: Looper vs RunLoop, GCD's pitfalls, how suspend/await compile into state machines, dispatchers, structured concurrency, Flow vs AsyncSequence, actors, main-thread discipline, testing, and a catalogue of race bugs."
---

These are my notes from learning concurrency on Android (Kotlin coroutines) and iOS (GCD and Swift Concurrency) together. The two platforms solve the same problems with different names, so I wrote each idea next to its counterpart.

---

## Module 1: Concurrency vs Parallelism

**Concurrency** means several tasks *make progress* during the same period of time. They may take turns on one thread, but none of them has to wait for another to finish completely before it can move forward.

**Parallelism** means several tasks *run at the same instant* on different CPU cores.

Coroutines and `async`/`await` are **concurrency models**. They let you write sequential-looking code that doesn't block the thread while it waits. Parallelism comes from whatever runs that code: **dispatchers** in Kotlin, **executors** in Swift.

### Failure families

| Family | What it looks like |
|---|---|
| **Blocking** | ANRs, jank, hangs. The app stops responding |
| **Races** | Operations happen in an unexpected order, so state ends up wrong |
| **Lifecycle leaks** | Memory leaks, crashes from updating a screen that's already gone |

---

## Module 2: Platform Threading Primitives

### Android: Looper

The main thread runs a **Looper** that takes messages from a queue one at a time. You post work to it with a `Handler`:

```kotlin
Handler(Looper.getMainLooper()).post { textView.text = "Done" }
```

- `Dispatchers.Main` in coroutines is built on this Looper.
- Other primitives: `Executor` / `ExecutorService` thread pools, `HandlerThread`, and the locks and atomics in `java.util.concurrent`.

### iOS: RunLoop and GCD

The main thread drives a **RunLoop**. **Grand Central Dispatch (GCD)** hands it work through queues:

- `DispatchQueue.main` is a serial queue that runs on the main thread.
- **Global concurrent queues** are grouped by Quality of Service (QoS): `.userInteractive`, `.userInitiated`, `.utility`, `.background`.

```swift
DispatchQueue.global(qos: .userInitiated).async {
    let image = decode(data)
    DispatchQueue.main.async { self.imageView.image = image }
}
```

QoS tells the scheduler how urgent the work is. High-QoS work (`.userInteractive`, `.userInitiated`) usually goes to the performance cores. Low-QoS work (`.utility`, `.background`) usually goes to the efficiency cores.

### Side note: cores

A **core** is a physical processing unit on the chip. Each core runs one stream of instructions at a time. Recent iPhone chips (A-series) have 6 cores: **2 performance + 4 efficiency**.

- **P-cores** are fast (above 4 GHz on the A19) and have large caches, but they use more power and produce more heat. They handle scrolling, app launch, games and video export.
- **E-cores** are slower and much more power-efficient. They handle music playback, downloads, notifications and other background work.

### GCD's shortcomings

**1. Thread explosion.** When a block blocks (on a semaphore, lock or synchronous I/O), its thread sits idle. To keep other queued work moving, GCD creates another thread. Submit 100 blocking blocks and GCD keeps adding threads until it hits its limit (around 64). Only 6 can actually run on a 6-core phone, so you pay for many idle threads. If the blocked threads are waiting on work that needs a free thread, nothing can run that work and the app **deadlocks**.

**2. `DispatchQueue.main.sync` from the main thread.** The main thread puts the block on the main queue and then waits for it to finish. The main queue is serial and only the main thread runs it, and the main thread is busy waiting. The block never runs and the app hangs.

Swift Concurrency fixes this. When you call a `@MainActor` function with `await` and you're already on the main actor, it runs right away. Otherwise the task **suspends** without blocking any thread and resumes when the main actor is free.

### What `@MainActor` actually does

To understand `@MainActor` you first need **actors**. An actor is a type that protects its own state by letting only one piece of code access it at a time. Code outside the actor can't touch that state directly. It has to `await`, which prevents data races.

```swift
actor BankAccount {
    var balance = 0
    func deposit(_ amount: Int) { balance += amount }
}

let account = BankAccount()
await account.deposit(100)   // ✅ hops onto the actor
account.deposit(100)         // ❌ compile error outside the actor
```

`MainActor` is a special **global actor** that Swift provides. There is one instance for the whole app, and its executor is the main dispatch queue, which the main run loop drains. Marking code `@MainActor` means it must run on the main thread, and **the compiler enforces it**.

Why the main thread?
1. UIKit, AppKit and SwiftUI are **not thread-safe**. They were designed to be used from one thread only.
2. The main thread is the one that drives rendering.

```swift
@MainActor
final class ProfileViewModel: ObservableObject {
    @Published var name = ""

    func load() async {
        let user = await api.getUser()   // suspends, main thread is free
        name = user.name                 // back on the main actor
    }
}

func backgroundWork(vm: ProfileViewModel) async {
    vm.name = "Ade"                          // ❌ compile error: main-actor isolated
    await MainActor.run { vm.name = "Ade" }  // ✅
}
```

### GCD → Swift Concurrency

| GCD | Swift Concurrency |
|---|---|
| `DispatchQueue.main` | `MainActor` |
| `DispatchQueue.main.async { … }` | `await MainActor.run { … }` or call a `@MainActor` function |
| `DispatchQueue.main.sync { … }` (deadlock risk) | No equivalent. You `await`, you never block |
| "remember to update UI on main" | `@MainActor`, enforced by the compiler |

---

## Module 3: Coroutines Under the Hood

A `suspend` function (or an `async` function in Swift) can **pause** at a suspension point while it waits for a result, without holding a thread.

An analogy: at a restaurant, the waiter takes your order and passes it to the kitchen. They don't stand at your table until the food is ready. They go and serve other tables, and when your food is ready, someone brings it to you and you carry on. Placing the order is the **suspension point**. The waiter is the thread, and it stays free while you wait.

### The problem suspension creates

A normal function keeps its local variables on the **thread's stack**. When the function returns, that stack frame is cleared and reused. With `await`, the function gives up the thread partway through, the thread goes off to run other code, and the stack frame would be overwritten. So the locals need to be stored somewhere else.

```swift
func makeProfile() async -> Profile {
    let id = 42
    let user = await fetchUser(id)
    let avatar = await fetchAvatar(user)
    return Profile(user, avatar)
}
```

Roughly, the compiler turns this into:

```swift
// The "sticky note": everything that must survive across a pause
class MakeProfileContinuation {
    var state = 0          // the bookmark
    var id = 0             // locals still needed after a pause
    var user: User?
    var avatar: Image?
}

func makeProfile_stateMachine(_ c: MakeProfileContinuation) {
    switch c.state {
    case 0:
        c.id = 42
        c.state = 1
        fetchUser(c.id, then: { result in      // "when done, call me back"
            c.user = result
            makeProfile_stateMachine(c)        // resume at state 1
        })
        return                                 // ← thread is released here

    case 1:
        c.state = 2
        fetchAvatar(c.user!, then: { result in
            c.avatar = result
            makeProfile_stateMachine(c)        // resume at state 2
        })
        return                                 // ← thread released again

    case 2:
        finish(Profile(c.user!, c.avatar!))
    }
}
```

**Each suspension point becomes a state in a state machine. Locals that must survive a suspension point are stored in a heap-allocated continuation object.**

### Consequences

- **Suspending doesn't block the thread.** In Kotlin the function returns `COROUTINE_SUSPENDED` and the thread is free. Resuming re-enters the state machine at the saved state.
- **Coroutines are cheap.** A coroutine is a small heap object, not a thread, so you can run hundreds of thousands of them.
- **A suspend function can still block** if it calls blocking code (`Thread.sleep`, blocking I/O, heavy CPU loops). `suspend` doesn't make code non-blocking. It only allows it to be.

### Dispatchers

A dispatcher decides **which thread(s)** a coroutine runs and resumes on.

| Dispatcher | Backed by | Use for |
|---|---|---|
| `Dispatchers.Main` | Main Looper | UI updates |
| `Dispatchers.Main.immediate` | Main Looper, but runs inline if already on main | Skipping an extra trip through the queue when already on main |
| `Dispatchers.Default` | Pool sized to CPU cores | CPU-bound work: parsing, sorting, diffing |
| `Dispatchers.IO` | Elastic pool (default cap 64 threads, shares threads with Default) | Blocking I/O |
| `.limitedParallelism(n)` | A view over an existing dispatcher | Capping concurrency for one resource |

```kotlin
suspend fun parse(json: String): Model = withContext(Dispatchers.Default) {
    Json.decodeFromString(json)
}

// Cap concurrent DB queries at 4, however many coroutines ask
val dbDispatcher = Dispatchers.IO.limitedParallelism(4)

repeat(1000) {
    launch(dbDispatcher) { database.query(/* ... */) }
}
```

**Inject dispatchers.** If you hardcode `Dispatchers.IO`, tests can't swap in a test dispatcher, so you can't use virtual time.

---

## Module 4: Structured Concurrency and Scope

Every coroutine has a **parent scope**:
- A scope doesn't complete until **all its children complete**.
- Cancelling a scope **cancels all its children**.
- A child's failure **propagates to its parent**.

### Scopes and their uses

| Scope | Lifetime | Use for |
|---|---|---|
| `viewModelScope` | Until the ViewModel is cleared | Screen-level work |
| `lifecycleScope` | Until the Lifecycle is destroyed | UI work in an Activity/Fragment |
| `rememberCoroutineScope()` | Until the composable leaves composition | Event-driven work (click handlers) |
| `LaunchedEffect(key)` | Until the key changes or the composable leaves | Work tied to composition |
| `coroutineScope { }` | Until all children finish | Parallel decomposition inside a suspend function |
| App-level scope | Process lifetime | Work that must outlive a screen |
| `GlobalScope` | Never cancelled | Almost nothing (see below) |

```kotlin
suspend fun loadDashboard(): Dashboard = coroutineScope {
    val posts = async { api.posts() }
    val stories = async { api.stories() }
    Dashboard(posts.await(), stories.await())
}
```

If `stories()` fails, `posts` is cancelled automatically and the exception propagates to the caller.

### Job vs SupervisorJob

- **`Job`**: a child failure cancels the parent and all siblings.
- **`SupervisorJob`**: a child failure doesn't affect siblings.

```kotlin
supervisorScope {
    launch { syncContacts() }
    launch { syncPhotos() }
}
```

If `syncContacts()` fails, `syncPhotos()` keeps going.

**`GlobalScope`** has no parent and no lifetime. Coroutines launched in it belong to the whole process. Nothing cancels them automatically and nothing waits for them. It's the Kotlin version of GCD's fire-and-forget problem.

### Cancellation is cooperative

Cancelling a coroutine **sets a flag**. The coroutine only stops at a suspension point or at an explicit check. A tight CPU loop needs to check for itself:

```kotlin
suspend fun crunch(items: List<Item>) = withContext(Dispatchers.Default) {
    for (item in items) {
        ensureActive()      // throws if cancelled
        heavyCompute(item)
    }
}
```

Cancellation is signalled by throwing **`CancellationException`**. That makes broad catches dangerous:

```kotlin
// ❌ swallows cancellation, so the coroutine keeps running
try { api.load() } catch (e: Exception) { showError(e) }

// ❌ runCatching also catches CancellationException
val result = runCatching { api.load() }

// rethrow cancellation, handle the real errors
try { api.load() }
catch (e: CancellationException) { throw e }
catch (e: IOException) { showError(e) }
```

### Cleanup that must run

```kotlin
try {
    upload()
} finally {
    withContext(NonCancellable) {
        dao.markUploadInterrupted(id)
    }
}
```

Use `NonCancellable` only for **short cleanup**, never for real work.

### Exception propagation

| Builder | What happens to an exception |
|---|---|
| `launch` | Propagates to the parent immediately |
| `async` | Stored in the `Deferred` and thrown on `await()`. Also propagates to the parent under a regular `Job` |
| `coroutineScope` | Rethrows the first child failure to the caller |
| `supervisorScope` | Each child handles its own failure |

### Timeouts

```kotlin
val result = withTimeoutOrNull(5_000) { api.search(query) }  
```

---

## Module 5: Flow

### Cold vs hot

- **Cold flow** (`flow { }`, Room queries, network streams): nothing runs until someone collects, and **each collector gets its own execution**. It doesn't hold a value.
- **Hot flow** (`StateFlow`, `SharedFlow`): **one shared stream** that is active whether or not anyone is collecting. `StateFlow` always holds the latest value. Use it for UI state, events, and sharing one upstream.

```kotlin
val notes: Flow<List<Note>> = dao.observeNotes()

val uiState: StateFlow<UiState> = notes
    .map { UiState.Loaded(it) }
    .stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000),
        initialValue = UiState.Loading,
    )
```

`WhileSubscribed(5_000)` keeps the upstream alive for 5 seconds after the last collector leaves. That's long enough to survive a configuration change without restarting the query.

### Concurrency operators

| Operator | What it does |
|---|---|
| `map`, `filter` | Sequential transforms |
| `flatMapLatest` | Cancels the previous inner flow when a new value arrives. Ideal for search-as-you-type |
| `flatMapMerge` | Runs inner flows concurrently |
| `debounce` | Waits for a quiet period |
| `distinctUntilChanged` | Skips repeated values |
| `conflate` | Drops intermediate values if the collector is slow |
| `buffer` | Lets the producer and collector run at different speeds |
| `flowOn(dispatcher)` | Runs **upstream** operators on another dispatcher |
| `combine` | Latest value from several flows |

**Rule of thumb:** UI **state** goes in `StateFlow`. One-off **events** (snackbar, navigation) go in `SharedFlow` or a `Channel`. A `Channel` delivers each event exactly once, to **one** collector.

---

## Module 6: Swift Concurrency

### async/await and tasks

```swift
func loadProfile(id: String) async throws -> Profile {
    let user = try await api.user(id)
    let avatar = try await api.avatar(user)
    return Profile(user: user, avatar: avatar)
}
```

As in Kotlin, async functions are split at `await` points. They run on a **cooperative thread pool** with roughly one thread per core. The runtime's rule is that tasks must always make forward progress and **must never block a thread in the cooperative pool**. With so few threads, one blocked thread hurts the whole app.

### Kinds of task

| Construct | Inherits | Use for |
|---|---|---|
| `async let` | Priority, task-locals (structured child) | A fixed number of concurrent child operations |
| `withTaskGroup` | Same as `async let` | A dynamic number of children |
| `Task { }` | Actor context, priority, task-locals | Bridging from sync code |
| `Task.detached { }` | Nothing | Rarely the right choice |
| `.task { }` modifier | Main actor. Cancelled when the view disappears | Loading data for a view |

```swift
func loadDashboard() async throws -> Dashboard {
    async let posts = api.posts()
    async let stories = api.stories()
    return try await Dashboard(posts: posts, stories: stories)
}
```

### AsyncSequence

`AsyncSequence` is Swift's counterpart to `Flow`. You consume it with `for try await value in sequence`. `AsyncStream` builds one from callback-based APIs.

### Actors, isolation and Sendable

An actor protects its mutable state by letting **only one task at a time** run on it.

```swift
actor ImageCache {
    private var storage: [URL: UIImage] = [:]

    func image(for url: URL) -> UIImage? { storage[url] }
    func insert(_ image: UIImage, for url: URL) { storage[url] = image }
}

let cached = await cache.image(for: url)
```

Annotate UI types and view models with `@MainActor`:

```swift
@MainActor
@Observable
final class FeedViewModel {
    var items: [Item] = []

    func refresh() async {
        let fresh = await repo.fetch()   // runs off the main actor
        items = fresh                    // back on main
    }
}
```

**`Sendable`** marks types that are safe to pass across isolation boundaries (between actors or tasks). Value types whose members are all Sendable, immutable final classes, and actors are all Sendable.

> **Watch out for actor reentrancy.** An actor only guarantees one task at a time *between* `await`s. While it's suspended, another call can run and change its state. Always re-check state after an `await`.

---

## Module 7: Shared Mutable State

| Mechanism | Kotlin | Swift |
|---|---|---|
| Mutual exclusion | `Mutex` (coroutines), `synchronized`, `ReentrantLock` | Actor isolation, `Mutex` (Synchronization) |
| Visibility of a single field | `@Volatile` | Atomics |
| Atomic read-modify-write | `AtomicInteger`, `AtomicReference`, `MutableStateFlow.update` | `Atomic<Int>` |
| Thread confinement | Single-threaded dispatcher, `limitedParallelism(1)` | Actor, `@MainActor`, serial queue |

```kotlin
private val _state = MutableStateFlow(State())

// Atomic compare-and-set loop: no lost updates
fun increment() = _state.update { it.copy(count = it.count + 1) }

// synchronized blocks the thread, and you can't suspend inside it
synchronized(lock) { cache.put(key, value) }

// Mutex suspends instead of blocking, so suspend calls are allowed inside
mutex.withLock { api.call() }
```

### Detecting races

- **Thread Sanitizer (TSan)**: a checkbox in the Xcode scheme's diagnostics.
- **Swift 6 strict concurrency**: catches many data races **at compile time**.
- **Stress tests**: run the suspicious operation thousands of times concurrently.
- **Lincheck** (JVM): systematically tests concurrent data structures.

---

## Module 8: Main-Thread Discipline

### What doesn't belong on the main thread

1. Disk I/O, including "tiny" reads from SharedPreferences/UserDefaults, large files, and DB queries
2. Network calls
3. JSON parsing of non-trivial payloads
4. Image decoding and resizing
5. Cryptography and hashing large data
6. Acquiring a lock that a background thread might hold
7. Synchronous IPC to a system service that may be slow

### Detection tools

```kotlin
if (BuildConfig.DEBUG) {
    StrictMode.setThreadPolicy(
        StrictMode.ThreadPolicy.Builder()
            .detectDiskReads().detectDiskWrites().detectNetwork()
            .penaltyLog()
            .build()
    )
}
```

On iOS:
- **Main Thread Checker**: flags UIKit/AppKit calls made off the main thread.
- **Hang detection**: Xcode's hang reports and the Instruments *Hangs* template.
- **MetricKit**: `MXHangDiagnostic` for field data.
- **Runtime assertions**: `dispatchPrecondition(condition: .onQueue(.main))` and `MainActor.assertIsolated()`.

### Hidden main-thread blockers

- SDK initialisation at startup in `Application.onCreate` / `didFinishLaunching`
- Lazy properties that hit the disk on first access, when that first access happens in a UI callback
- Synchronous waits on async work: `runBlocking` on main, `semaphore.wait()` on main
- Binder calls to system services during scroll

---

## Module 9: Testing Concurrent Code

### Kotlin: virtual time

```kotlin
@Test
fun debouncedSearch_onlyQueriesOnce() = runTest {
    val api = FakeSearchApi()
    val vm = SearchViewModel(api, dispatcher = StandardTestDispatcher(testScheduler))

    vm.onQuery("k")
    vm.onQuery("ko")
    vm.onQuery("kot")

    advanceTimeBy(299)
    assertEquals(0, api.calls)

    advanceUntilIdle()
    assertEquals(listOf("kot"), api.queries)
}
```

No real waiting happens. The test scheduler moves a virtual clock forward.

### Swift

- Swift Testing and XCTest both support `async` test functions.
- **Inject a clock** (`any Clock<Duration>`) instead of calling `Task.sleep` directly, so tests can use a controllable clock.
- Avoid timing-based sleeps in tests. Await an explicit signal or use `confirmation`.
- Run the suite under Thread Sanitizer in CI periodically.

### Testing interleavings

Most concurrency bugs only show up under particular interleavings:
- Run the same operation concurrently N times and **assert invariants** afterwards.
- Use a fake that **suspends at a point you control**, so you can force a specific ordering.
- Randomise the ordering with a seed and **print the seed on failure** so the failure can be reproduced.

---

## Race-Condition Catalogue

| # | Bug | Symptom | Fix |
|---|---|---|---|
| 1 | Swallowed `CancellationException` | Work continues after the screen closes; zombie retries | Rethrow it; avoid `runCatching` in coroutines |
| 2 | Lost update on shared state | Counters off, toggles flip back | `update {}`, an actor, or confinement |
| 3 | Actor reentrancy | Duplicate downloads, double charges | Store in-flight tasks; re-check state after `await` |
| 4 | Stale response overwrites fresh | Old search results replace new ones | `flatMapLatest`; cancel the previous task; compare request IDs |
| 5 | UI update after destroy | Crash updating a detached view | Lifecycle-aware collection; structured scopes |
| 6 | Double-tap double action | Two orders, two navigations | Disable while in flight; idempotency keys; single-flight |
| 7 | Main-thread deadlock | Frozen app, no crash | Never block main while waiting for work that needs main |
| 8 | Leaked listener | Battery drain, memory growth | `awaitClose` / `onTermination` cleanup |
| 9 | Unbounded parallelism | Rate limits, OOM from 500 concurrent image decodes | `limitedParallelism`; semaphore-style limits in task groups |
| 10 | Initialisation race | Crash on cold start only | Initialise once, behind a lock or a thread-safe lazy holder |
| 11 | Collecting in the background | Wasted work, crashes when the UI isn't attached | `repeatOnLifecycle`, `collectAsStateWithLifecycle`, `.task` |
| 12 | Continuation never resumed | Screen hangs, task leaks | Resume on every path, including errors and cancellation |
