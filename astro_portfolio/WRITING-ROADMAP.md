# Writing roadmap

Goal: a library of ~100 deep technical articles across **Flutter, Compose/Kotlin, Swift/SwiftUI, Rust and Go**, on the scale of doveletter.dev (94 articles, Android-only).

## How every article is made

1. **Source first.** Every internals claim is checked against the framework's real source, pinned to a version (e.g. "Flutter 3.38, `packages/flutter/lib/src/widgets/framework.dart`"). Quote short, real excerpts, not paraphrased pseudo-code.
2. **One running analogy** and a table mapping it to the real things (the house/blueprint, apartment/workers pattern).
3. **Parts that build on each other**, code with the explanation right after it, a symptom → cause → fix table, numbered rules at the end, and a "What's next" link.
4. **Measure when you can.** One benchmark with a stated method beats ten claims.
5. **Link 2–3 related posts and notes** at the end of every article.
6. **Real stories are yours to add.** Production numbers and incidents come from you, never invented.

Status: ✅ published · ✍️ drafted · blank = planned

---

## Flutter (25)

**Series: Flutter Internals**
- ✍️ Flutter Internals: A Deep Dive (overview)
- How Element.updateChild Reconciles Your Widget Tree
- Keys Under the Hood: ValueKey, ObjectKey and How GlobalKey Moves State
- InheritedWidget Internals: How Dependencies Are Tracked and Notified
- Inside BoxConstraints: How Flutter Lays Out in a Single Pass
- Relayout and Repaint Boundaries: What Flutter Skips and Why
- The Frame Pipeline: From Vsync to drawFrame to Raster
- How Slivers Work: Inside CustomScrollView and RenderSliver
- How ListView.builder Builds Only What You See
- Inside the Animation System: Ticker, AnimationController and Curves
- How Hot Reload Actually Works in the Dart VM
- Impeller vs Skia: Why Shader Jank Disappeared
- How Flutter Draws Text: Paragraph, TextPainter and Line Breaking
- Inside GestureArena: How Flutter Decides Who Wins a Tap
- How Navigator 2.0 and the Router Really Work

**Series: Dart Under the Hood**
- The Dart Event Loop: Microtasks, Events and Frames
- Isolates Internals: Memory, Messages and Isolate.exit
- How async/await Compiles in Dart
- Dart FFI Under the Hood: Calling C and Rust Without Channels
- Platform Channels Internals: Codecs, BinaryMessenger and Threads

**State and architecture**
- How Provider Uses InheritedWidget (and Where It Stops Scaling)
- Riverpod Internals: How Providers Track and Dispose Dependencies
- Bloc Internals: Streams, Transformers and Event Concurrency
- ✅ Implementing Unit Tests for Riverpod
- ✅ Building A Synchronous Native Key-Value Database for Flutter + Rust

## Jetpack Compose and Kotlin (22)

**Series: Kotlin Concurrency**
- ✍️ Master Concurrency in Kotlin: The Fundamentals (Part 1)
- Shared Mutable State in Kotlin: Mutex, Atomics and StateFlow (Part 2)
- Flow Under the Hood: Cold Streams, Operators and Backpressure (Part 3)
- How suspend Functions Compile into State Machines (Part 4)
- Structured Concurrency Internals: Job Trees and Cancellation (Part 5)

**Series: Compose Through a Flutter Developer's Eyes**
- ✅ Getting Started with Jetpack Compose: A Flutter Developer's Perspective
- Recomposition vs Rebuild: How Compose and Flutter Decide What to Redo
- remember vs State: Where Compose and Flutter Keep Your Data
- Modifier vs Widget Wrapping: Two Answers to the Same Problem
- LazyColumn vs ListView.builder: Lazy Lists Compared Under the Hood
- Compose Layout vs Flutter Constraints: Measuring in One Pass

**Compose internals**
- The Three Phases of Compose: Composition, Layout, Drawing
- Stability and Skipping: Why Your Composable Recomposes
- The Snapshot System: How Compose Observes State
- derivedStateOf and snapshotFlow Under the Hood
- Side Effects Internals: LaunchedEffect, DisposableEffect and RememberObserver

**Android platform**
- How Android's Main Thread Works: Looper, Handler, MessageQueue
- ANRs Under the Hood: How Android Decides Your App Froze
- ViewModel Internals: How It Survives Configuration Changes
- How SavedStateHandle Survives Process Death
- WorkManager Internals: How Background Work Survives Reboots
- R8 and Code Shrinking: What Actually Gets Removed

## Swift and SwiftUI (20)

**Series: Swift Concurrency**
- Swift Concurrency Fundamentals: Tasks, Executors and the Cooperative Pool
- How async/await Compiles: Continuations and Suspension in Swift
- Actors Under the Hood: Isolation, Executors and Reentrancy
- @MainActor Internals: How the Compiler Keeps You on the Main Thread
- Sendable and Strict Concurrency: What Swift 6 Checks and Why
- AsyncSequence and AsyncStream Internals
- Task Groups and Cancellation: Structured Concurrency in Swift
- GCD to Swift Concurrency: A Migration Guide From the Inside

**SwiftUI internals**
- How SwiftUI Diffs Views: Identity, Lifetime and Dependencies
- @State, @Binding and @Observable Under the Hood
- The Observation Framework: How @Observable Tracks Reads
- How SwiftUI Lays Out Views: Proposals and the Layout Protocol
- Why Your SwiftUI View Body Runs Too Often
- List and LazyVStack Internals: Lazy Rendering in SwiftUI

**Swift language and runtime**
- Value Types, Copy-on-Write and When Swift Actually Copies
- ARC Internals: Strong, Weak, Unowned and Retain Cycles
- Protocol Witness Tables: How Swift Dispatches Protocol Calls
- Generics vs Existentials: some, any and the Cost of Each
- Swift and Rust Interop: Calling Rust From iOS
- The iOS RunLoop Explained

## Rust (18)

**Series: Rust for Mobile Engineers**
- ✍️ (note) Rust Fundamentals
- Ownership and Borrowing for Kotlin and Swift Developers
- Lifetimes Without Fear: What the Borrow Checker Is Protecting
- Traits vs Interfaces vs Protocols: Rust, Kotlin and Swift Compared
- Error Handling: Result, ? and thiserror vs Exceptions
- Smart Pointers: Box, Rc, Arc and RefCell Explained

**Async and concurrency**
- How async Rust Works: Futures, Polling and Wakers
- Inside Tokio: The Scheduler, Work Stealing and the Reactor
- Send and Sync: How Rust Proves Thread Safety at Compile Time
- Mutex vs RwLock vs Channels: Choosing Concurrency Primitives
- Pin and Unpin Explained Without Hand-Waving

**Rust in production**
- flutter_rust_bridge Under the Hood
- Building a Write-Ahead Log in Rust
- AES-GCM With AAD in Rust: Binding Ciphertext to Its Context
- Zero-Copy Parsing With serde and Borrowed Data
- Axum Internals: How Extractors and Tower Middleware Work
- SQLx Compile-Time Checked Queries: How the Macro Talks to Your Database
- Benchmarking Rust With Criterion: A Method That Holds Up

## Go (17)

**Series: Go Runtime Internals**
- The Go Scheduler: G, M and P Explained
- How Goroutines Grow Their Stacks
- Channels Under the Hood: hchan, Buffers and Blocking
- select Internals: How Go Picks a Ready Case
- The Go Garbage Collector: Tricolour Marking and Write Barriers
- Escape Analysis: Why Your Variable Ended Up on the Heap
- Interfaces Internals: itab, Type Assertions and nil Interfaces

**Go in production**
- context.Context Under the Hood: Cancellation Trees
- sync.Mutex Internals: Spinning, Starvation Mode and Fairness
- errors.Join, Wrapping and errors.Is: How Go Errors Chain
- Building a Rate Limiter in Go: Token Bucket From Scratch
- Graceful Shutdown in Go Services
- Profiling Go With pprof: Finding the Real Hotspot
- ✅ Taming the Dependencies: Dependency Injection in Go with Uber Fx
- ✅ Effortless Concurrency: Asynq Messaging Queue in Go
- ✅ Designing and Building a Microservice with Golang, Python, and Clean Architecture
- ✅ Exploring gRPC and Flutter for Modern App Development

## Cross-platform (the series nobody else can write) (8)

- Three Ways to Redraw a Screen: Flutter, Compose and SwiftUI Compared
- Main Thread Discipline on Android, iOS and Flutter
- Coroutines vs Swift Concurrency vs Dart Isolates
- State Management Across Flutter, Compose and SwiftUI: Same Problem, Three Answers
- Offline-First Sync on Android and iOS: One Design, Two Native Implementations
- Image Loading Under the Hood: Coil, Kingfisher and Flutter's ImageCache
- App Startup Internals: Cold Start on Android, iOS and Flutter
- Calling Rust From Kotlin, Swift and Dart: One Core, Three Bridges

---

**Total: ~110 titles** (8 already published, 2 drafted).

At 2 articles a week this is about a year. A realistic order: finish the in-progress series first (Kotlin Concurrency Part 2, Flutter Internals parts), alternating with one Swift or Rust piece so every topic grows.
