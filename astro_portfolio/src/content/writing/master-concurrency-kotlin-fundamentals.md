---
title: "Master Concurrency in Kotlin: The Fundamentals"
excerpt: "From how Android runs your app and draws each frame, up to coroutines, dispatchers, scopes, Job vs SupervisorJob and exception handling, explained with one apartment-building analogy you won't forget."
date: "2026-12-09"
readMins: 18
tags: ["kotlin", "android", "concurrency", "coroutines"]
image_url: "/writing/kotlin-concurrency/01_process.gif"
---

Concurrency is one of those concepts that looks deceptively complicated until you actually take the time to understand what it is. Most tutorials jump straight to `launch` and `async`, and you end up memorising APIs without knowing what problem they solve.

This article goes the other way. We start with how the operating system actually runs your app and draws its screen, because once you see that, the need for concurrency becomes obvious. Then we build up, one piece at a time, to coroutines, dispatchers, scopes, jobs, `SupervisorJob` and exception handling.

Throughout, we'll use one picture and keep coming back to it:

| Real thing | Real World Illustrations |
| --- | --- |
| Process | Your apartment |
| Thread | A worker living in the apartment |
| Main thread | The one worker who paints the screen |
| MessageQueue | The worker's conveyor belt of tasks |
| Frame | One page of a flipbook |
| Coroutine | A task with a sticky note that says where to resume |
| Dispatcher | The manager who picks which team of workers runs a task |
| Scope and Job | The family a task belongs to |

If you remember the table, you'll remember the article.

## Part 1: How an Android app actually runs

Before we talk about doing many things at once, we need to know who is doing the work in the first place.

### Your app is a process

When you tap your app's icon, Android (which runs on Linux) creates a **process** for it.

The phone is a big apartment building. Every app gets its own apartment: its own rooms, its own furniture (memory), its own front door. Instagram can't walk into your apartment and move your couch. The building manager (the OS) hands out apartments and decides who gets electricity and water (CPU time and memory).

![Each app gets its own apartment: its own rooms and memory](/writing/kotlin-concurrency/01_process.gif)

Under the hood, Android starts every app by *forking* a pre-warmed process called **Zygote**, which already has the Android runtime (ART) and common framework classes loaded. That's why apps start faster than they would from scratch.

### Inside the process live threads

An empty apartment gets nothing done. Someone has to do the work, and that someone is a **thread**: a sequence of instructions the CPU runs one after another.

A thread is a worker in your apartment with a to-do list. They do one thing at a time, in order. When your process is created, you get exactly **one worker to start with: the main thread**.

A process can have many threads, and they all **share the same apartment (memory)**. Remember that. It's the source of most concurrency bugs.

![Threads are workers inside the process, each doing its own job](/writing/kotlin-concurrency/02_threads.gif)

### The main thread is a worker stuck in a loop

When your app starts, Android calls `ActivityThread.main()`. Simplified, it looks like this:

```kotlin
fun main() {
    Looper.prepareMainLooper()
    Looper.loop()
}
```

`Looper.prepareMainLooper()` gives the main thread its to-do list, the `MessageQueue`. Once the app is set up, `Looper.loop()` starts working through that list and never returns.

And `Looper.loop()` is essentially:

```kotlin
while (true) {
    val message = messageQueue.next()
    message.handle()
}
```

`messageQueue.next()` waits until a task is on the queue and hands it over. `message.handle()` runs it, and the loop goes back for the next one, forever.

The main thread stands next to a conveyor belt (the **MessageQueue**). Tasks roll down it: "the user tapped a button", "start this Activity", "draw the screen". The worker picks up one task, finishes it, picks up the next. Forever.

![The main thread takes one task off the MessageQueue, finishes it, then takes the next](/writing/kotlin-concurrency/04_message_queue.gif)

Every `onCreate()`, every click listener, every Compose recomposition is a task on that belt, handled by that **one** worker.

![The main thread repaints the screen, one frame about every 16 ms](/writing/kotlin-concurrency/03_main_thread.gif)

### How the screen gets drawn

Your screen isn't a still picture. It's a **flipbook**. On a 60 Hz display it shows 60 new pages every second, so your app has about **16 ms** to prepare each one. On a 120 Hz display, about **8 ms**.

Each frame goes through the same steps:

1. **VSYNC.** The display hardware signals: "new page coming, get it ready."
2. **Choreographer.** This Android class hears the signal and puts a "draw the next frame" task on the main thread's conveyor belt.
3. **Main thread.** It handles input, runs animations, then measures, lays out and records the drawing (in Compose: composition, layout, drawing).
4. **RenderThread.** A separate thread takes those recorded instructions and talks to the GPU to put real pixels on screen.

The display is a drummer. Every 16 ms it hits the drum, *boom*, and the main-thread worker has to paint the next flipbook page before the next *boom*.

![VSYNC, Choreographer, main thread, RenderThread: one frame per beat](/writing/kotlin-concurrency/05_frame_drawn.gif)

### What happens when the worker is busy

The main thread does **one thing at a time**. Now imagine this click listener:

```kotlin
button.setOnClickListener {
    val data = downloadHugeFile()
    textView.text = data
}
```

`downloadHugeFile()` takes about 3 seconds, and because it runs inside the click listener, it runs on the main thread. The screen only updates once it returns and `textView.text = data` runs.

The worker picks up "button clicked" and starts downloading. The drummer hits *boom*, and nobody paints. *Boom*, still nobody. Taps pile up on the belt, unhandled.

- A few missed frames is **jank**: stutters and frozen animations.
- If the main thread doesn't respond to input for about **5 seconds**, Android shows the "App isn't responding" dialog. That's an **ANR**, and Google Play tracks how often your app causes them.

The only person whose job is painting the flipbook has gone out to buy milk. Nobody paints, so the movie stops.

![A slow download on the main thread: taps pile up and the app ends in an ANR](/writing/kotlin-concurrency/06_main_thread_blocked.gif)

The main thread has one job nobody else can do: **keep the UI alive**. It must never wait on slow things like network calls, file and database access, or heavy calculations (parsing big JSON, processing images). The obvious fix is to hire more workers.

## Part 2: Why plain threads aren't enough

The classic fix is to start a new thread for slow work and post the result back to the main thread:

```kotlin
Thread {
    val data = downloadHugeFile()
    runOnUiThread { textView.text = data }
}.start()
```

The download now runs on a new background `Thread`, so the main thread stays free. `runOnUiThread { }` hands the result back to the main thread, because only the main thread may touch views.

It works, but threads come with three problems:

- **They're expensive.** Each thread gets its own stack of memory, typically around 1 MB on Android. Ten thousand of them would exhaust your app's memory.
- **They're wasteful.** A thread waiting on the network just stands there doing nothing, yet it still holds that memory.
- **They're hard to coordinate.** Getting results back, cancelling work when the user leaves the screen, combining two requests and handling errors all turn into callback spaghetti. Forget to cancel, and the thread updates a screen that no longer exists.

Hiring a new worker for every errand is expensive, and most of them spend their day standing by the door waiting for a delivery. What we want is fewer workers who never stand around waiting. That's exactly what coroutines give us.

## Part 3: Coroutines, workers who don't stand around waiting

A worker is making soup, and the recipe says "boil for 10 minutes." A *thread* stands by the pot staring at it for 10 minutes. A *coroutine* sticks a note on the pot, "I was at step 4, come back when it boils", and goes off to do something else. When the pot boils, any free worker reads the note and carries on from step 4.

![Blocking waits and does nothing; suspending does other work and resumes when ready](/writing/kotlin-concurrency/07_blocking_vs_suspending.gif)

A coroutine is **a task that can pause itself without blocking the thread it runs on**. Pausing is called **suspending**, and the sticky note is a **continuation**.

```kotlin
suspend fun loadUser(): User {
    val response = api.getUser()
    return response.toUser()
}
```

When `api.getUser()` starts the network call, the function suspends and the thread is free for other work. When the data arrives, the function resumes on the next line and returns `response.toUser()`.

The `suspend` keyword tells the compiler "this function may pause." The compiler then rewrites it into a state machine and quietly adds a `Continuation` parameter: the sticky note that remembers which step you were on and what your local variables held.

Because a suspended coroutine is just a small object, not a thread, you can run huge numbers of them on a handful of threads:

```kotlin
runBlocking {
    repeat(100_000) {
        launch {
            delay(1_000)
            print(".")
        }
    }
}
```

This starts 100,000 coroutines that each wait one second and print a dot. `delay()` suspends the coroutine without holding a thread, so all of them share a handful of threads.

Try that with 100,000 threads and your app falls over.

> **`delay()` vs `Thread.sleep()`.** `delay()` suspends: the worker leaves the pot and does other work. `Thread.sleep()` blocks: the worker falls asleep next to the pot and nobody else can use them. Never call `Thread.sleep()` inside a coroutine.

### Starting a coroutine: `launch` and `async`

You can only call a `suspend` function from another `suspend` function or from inside a coroutine. To start one, you use a **coroutine builder**:

```kotlin
scope.launch {
    saveToDatabase(user)
}

val user = scope.async { api.getUser() }
val posts = scope.async { api.getPosts() }
show(user.await(), posts.await())
```

`launch` is fire and forget: it starts work you don't need an answer from and returns a `Job`, not a result. `async` starts work that produces a value and returns a `Deferred<T>`, and `await()` is where you wait to collect it. Both requests here start at once, so they run at the same time and `show()` gets both results.

## Part 4: Dispatchers, which team does the job?

When a coroutine isn't paused, it still needs a thread to run on. The **dispatcher** decides which thread, or pool of threads, that is.

The apartment now has teams of workers, each good at different jobs. The dispatcher is the manager who says "you, go to that team."

![The dispatcher sends each task to the right team: Main, IO or Default](/writing/kotlin-concurrency/08_dispatchers.gif)

| Dispatcher | Who's on the team | Use it for |
| --- | --- | --- |
| `Dispatchers.Main` | The one main thread | Updating UI, small quick work |
| `Dispatchers.IO` | A large pool: 64 threads, or the number of CPU cores if that's higher | Waiting on things: network, disk, database |
| `Dispatchers.Default` | One thread per CPU core, at least 2 | Heavy thinking: sorting, parsing JSON, image processing |
| `Dispatchers.Unconfined` | Whoever happens to be there | Almost never; tests and special cases |

Why is IO's team so big and Default's so small? IO workers spend most of their time *waiting* on a server or a disk, so many can wait at once without overloading the CPU. Default workers are *crunching numbers*, and more threads than CPU cores just means they fight over the CPU.

A nice detail: `IO` and `Default` share the same underlying threads, so switching between them often costs no real thread hop.

### Switching teams with `withContext`

This is the pattern you'll write a thousand times:

```kotlin
viewModelScope.launch {
    showLoading()

    val user = withContext(Dispatchers.IO) {
        api.getUser()
    }

    val sorted = withContext(Dispatchers.Default) {
        user.friends.sortedBy { it.name }
    }

    showUser(user, sorted)
}
```

The coroutine starts on the main thread and shows the loading state there. `withContext(Dispatchers.IO)` moves the network call to the IO team, and when it finishes the code is back on the main thread automatically. `withContext(Dispatchers.Default)` does the same for the CPU-heavy sort, then `showUser()` runs on the main thread.

The main worker says "IO team, fetch this" and goes straight back to painting the flipbook. When IO is done, the result lands back on the main worker's conveyor belt. The screen never freezes.

> **Rule of thumb: make suspend functions main-safe.** Whoever writes a `suspend` function puts the `withContext(Dispatchers.IO)` *inside* it, so callers can call it from the main thread without thinking. Retrofit and Room already do this for their suspend functions.

### `Dispatchers.Main.immediate`

Plain `Dispatchers.Main` always puts your task at the back of the conveyor belt, even if you're already on the main thread. `Main.immediate` says "if I'm already on the main thread, just run it now." That's why `viewModelScope` and `lifecycleScope` use `Main.immediate` by default.

## Part 5: Scopes and structured concurrency, who's responsible?

Here's the scary question from Part 2: if you start work to load data and the user leaves the screen, **who stops it?**

Coroutines answer it with **structured concurrency**: every coroutine belongs to a **scope**, and coroutines form a family tree.

Every coroutine has a parent. Cancel the parent and all of its children are cancelled too. A parent isn't finished until all of its children have finished, so no work is left running unnoticed.

![A parent finishes when all children finish; cancelling the scope cancels them all](/writing/kotlin-concurrency/09_scope_and_job.gif)

```kotlin
class ProfileViewModel : ViewModel() {
    fun load() {
        viewModelScope.launch {
            launch { loadUser() }
            launch { loadPosts() }
        }
    }
}
```

The outer `launch` is the parent and the two inner `launch` calls are its children. When the user leaves the screen, the ViewModel is cleared, which cancels `viewModelScope`, then the parent, then both children, with no extra code.

Android gives you ready-made scopes tied to things that have a lifetime:

| Scope | Cancelled when |
| --- | --- |
| `viewModelScope` | The ViewModel is cleared |
| `lifecycleScope` | The Activity or Fragment is destroyed |
| `rememberCoroutineScope()` (Compose) | The composable leaves the composition |

> **Avoid `GlobalScope`.** It has no parent and lives as long as the whole app, so nothing will ever cancel it for you. Work started there keeps running after the screen that started it is gone.

### CoroutineContext: the coroutine's ID card

Every coroutine carries a **context**, a small bag of settings. The four you'll meet most:

- **Job:** its place in the family tree (can it be cancelled, who is its parent).
- **Dispatcher:** which team of threads runs it.
- **CoroutineName:** a name for debugging.
- **CoroutineExceptionHandler:** what to do if it fails and nobody catches the exception.

You combine them with `+`, and children inherit their parent's context unless they override part of it:

```kotlin
val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main + CoroutineName("Profile"))
```

## Part 6: Job and cancellation

Every `launch` returns a **Job**, a handle to the coroutine and its node in the family tree:

```kotlin
val job = scope.launch { pollServerForever() }

job.isActive
job.cancel()
job.join()
```

`job.isActive` tells you whether the coroutine is still running. `job.cancel()` asks it to stop, and `job.join()` waits until it has fully finished.

### Cancellation is cooperative

`cancel()` doesn't kill a coroutine instantly. It politely *asks* it to stop, and the coroutine notices at its next **suspension point** (`delay`, `withContext`, `await` and so on). Code that never suspends never notices:

```kotlin
scope.launch(Dispatchers.Default) {
    for (i in 0 until 1_000_000_000) {
        ensureActive()
        crunchNumbers(i)
    }
}
```

On every pass of the loop, `ensureActive()` checks whether the coroutine has been cancelled and stops it there if so. Without that check, the loop would run to the end even after `cancel()`.

Cancellation is a request, not a forced stop. A coroutine only stops if it checks for that request now and then. Calling `ensureActive()`, checking `isActive` or calling `yield()` is that check.

If you need to run cleanup that itself suspends after cancellation (closing a connection, saving a draft), wrap it in `withContext(NonCancellable) { ... }` inside a `finally` block.

### The `CancellationException` trap

Cancellation works by throwing a special `CancellationException` at the suspension point. If you catch every exception, you swallow the cancellation and your coroutine keeps running after it should have stopped:

```kotlin
try { api.getUser() } catch (e: Exception) { showError(e) }

try {
    api.getUser()
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    showError(e)
}
```

The first version is wrong: catching `Exception` also catches `CancellationException`, so the coroutine never learns it was cancelled. The second version is right: it rethrows `CancellationException` first and only shows an error for real failures.

The same trap hides in `runCatching { }` around suspend calls: it catches `CancellationException` too.

## Part 7: Job vs SupervisorJob, what happens when a child fails?

This is the part that confuses almost everyone, and the answer is one rule.

```mermaid
flowchart TB
    subgraph J["Job: one failure cancels the whole family"]
        JP["Parent: Job<br/>fails too"]
        JP --- JU["loadUser<br/>cancelled"]
        JP --- JPo["loadPosts<br/>throws"]
        JP --- JF["loadFriends<br/>cancelled"]
    end
    subgraph S["SupervisorJob: the failure stays with one child"]
        SP["Parent: SupervisorJob<br/>unaffected"]
        SP --- SU["loadUser<br/>keeps running"]
        SP --- SPo["loadPosts<br/>throws"]
        SP --- SF["loadFriends<br/>keeps running"]
    end
    classDef failed fill:#3a1d1d,stroke:#d14343,color:#f5d5d5
    classDef cancelled fill:#3a2f15,stroke:#e0a100,color:#f5e6c4
    classDef ok fill:#163220,stroke:#2e9e44,color:#cdebd3
    class JP,JPo,SPo failed
    class JU,JF cancelled
    class SU,SF ok
```

With a regular Job, one child's failure cancels its siblings and its parent. With a SupervisorJob, only the child that threw fails.

### Regular `Job`: one fails, everyone fails

With a normal `Job`, when one child throws:

1. That child fails.
2. It tells its parent, "I failed."
3. The parent cancels all its other children.
4. The parent fails too and tells *its* parent, all the way up the tree.

The children share one fate. If any one of them fails, the parent cancels the rest and fails too.

```kotlin
val scope = CoroutineScope(Job())

scope.launch {
    launch { loadUser() }
    launch { throw IOException("Posts failed") }
    launch { loadFriends() }
}
```

The second child throws an `IOException`. That failure cancels its siblings, `loadUser()` and `loadFriends()`, then fails the parent, and the scope is dead: it can't start new work.

That's what you **want** when tasks depend on each other. If you need the user *and* their posts to build one screen, there's no point carrying on when one has failed.

### `SupervisorJob`: one fails, the others carry on

A `SupervisorJob` changes one rule: **a child's failure doesn't cancel its siblings or its parent.**

Each child succeeds or fails on its own. One failure doesn't affect the others.

```kotlin
val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

scope.launch { loadUser() }
scope.launch { throw IOException("Posts failed") }
scope.launch { loadFriends() }
```

Again the second coroutine throws, but this time it fails alone. `loadUser()` and `loadFriends()` keep running, and the scope stays usable.

Use it for **independent** tasks, like separate widgets on a dashboard. This is exactly why `viewModelScope` and `lifecycleScope` are built on a `SupervisorJob`: one failed request shouldn't kill your whole ViewModel.

> **"Doesn't affect siblings" doesn't mean "the exception disappears."** The failed child still has to handle its exception, with try/catch or a `CoroutineExceptionHandler`. Otherwise, on Android, the app still crashes.

### The most common `SupervisorJob` mistake

```kotlin
scope.launch(SupervisorJob()) {
    launch { throw Exception() }
    launch { loadFriends() }
}
```

This looks supervised, but it isn't: the first child's exception still cancels its sibling.

The `SupervisorJob()` you passed becomes the parent of the *outer* `launch`, not of the inner ones. The outer `launch` creates its own regular `Job` for its body, and the two inner children belong to that. Worse, you've cut this coroutine out of `scope`'s family tree, so cancelling `scope` no longer cancels it.

The fix is `supervisorScope`:

```kotlin
scope.launch {
    supervisorScope {
        launch { throw Exception() }
        launch { loadFriends() }
    }
}
```

Inside `supervisorScope`, the first child fails alone, so handle its exception there. `loadFriends()` keeps running.

`coroutineScope { }` and `supervisorScope { }` are the `Job` and `SupervisorJob` versions of the same thing: a mini scope that waits for all its children to finish.

|  | `Job` / `coroutineScope` | `SupervisorJob` / `supervisorScope` |
| --- | --- | --- |
| A child fails: siblings | Cancelled | Keep running |
| A child fails: parent | Fails too | Unaffected |
| Use when | Tasks depend on each other (all or nothing) | Tasks are independent |
| Example | Load user and posts to build one screen | Separate dashboard widgets |

## Part 8: Where do exceptions actually go?

`launch` and `async` treat failures differently:

- **`launch`** reports its exception as soon as it fails, and the exception travels up the family tree. Catch it *inside* the coroutine with try/catch, or let a `CoroutineExceptionHandler` log it. A handler only takes effect on a **root** coroutine (or a direct child of a supervisor); one installed on an inner child is ignored.
- **`async`** stores its exception and rethrows it when you call `await()`. But in a regular `Job` tree, a failed `async` **still cancels its parent** straight away, even if you wrap `await()` in try/catch.

So when you want to run requests in parallel and handle a failure yourself, wrap them in their own scope and catch around *that*:

```kotlin
viewModelScope.launch {
    try {
        val (user, posts) = coroutineScope {
            val user = async { api.getUser() }
            val posts = async { api.getPosts() }
            user.await() to posts.await()
        }
        showContent(user, posts)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        showError(e)
    }
}
```

`coroutineScope` rethrows its children's failure to whoever called it, so the try/catch sees it and `viewModelScope` stays healthy.

And a last-resort logger for a scope you own:

```kotlin
val handler = CoroutineExceptionHandler { _, e -> Log.e("Sync", "Unhandled", e) }
val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO + handler)

scope.launch { syncContacts() }
```

`CoroutineExceptionHandler` catches any failure nobody else handled. Because it is part of the scope, a failure in `syncContacts()` is logged instead of crashing the app.

## Putting it all together

Back to the apartment one last time:

- **Process:** your apartment, with its own memory.
- **Main thread:** the one worker who paints the flipbook every 16 ms. Never make them wait.
- **Thread:** another worker. Useful, but expensive, and it blocks while waiting.
- **Coroutine:** a task with a sticky note. It can pause, free its worker and resume later.
- **Dispatcher:** the manager who picks the team: Main for UI, IO for waiting, Default for crunching.
- **Scope:** the family a task belongs to, so it's cleaned up when the screen goes away.
- **Job:** the task's place in the family tree; lets you cancel it or wait for it.
- **Job vs SupervisorJob:** group project (one fails, all fail) vs individual homework (failures stay contained).

Five rules to take with you:

1. Never block the main thread. Move slow work with `withContext`.
2. Make your suspend functions main-safe.
3. Launch from a lifecycle-aware scope, never `GlobalScope`.
4. Never swallow `CancellationException`.
5. Use `supervisorScope` for independent work, `coroutineScope` for all-or-nothing work. Don't pass `SupervisorJob()` to `launch`.

### What's next

Remember that every worker shares the same apartment? When two coroutines on different threads change the same variable at the same time, you get race conditions. The next article covers shared mutable state: what goes wrong, and how `Mutex`, atomics and `StateFlow` fix it.
