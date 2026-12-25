---
title: "Flutter Internals: A Deep Dive"
excerpt: "Everything that happens between runApp() and pixels on the glass: the widget, element and render trees, how setState schedules a frame, layout by constraints, painting into layers, the engine's threads, Impeller, isolates and platform channels."
date: "2026-12-09"
readMins: 24
tags: ["flutter", "dart", "internals", "performance"]
---

Most Flutter developers can build a screen in an afternoon. Far fewer can explain why a `const` constructor makes a rebuild cheaper, why a list loses its state when you reorder it, or why an animation janks even though your `build()` method is tiny.

All of those questions have the same answer: you need to know what Flutter does with your widgets after `build()` returns. This article follows a frame from `runApp()` all the way to pixels on the screen, one layer at a time.

We'll use one picture throughout. Flutter is a **construction company** building a house that gets redesigned sixty times a second.

| Real thing | In the construction company |
| --- | --- |
| Widget | A blueprint. Cheap paper, thrown away and redrawn constantly |
| Element | The site manager who remembers what's actually built and compares blueprints |
| RenderObject | The building itself: walls that are measured, placed and painted |
| Layer | A photo of part of the building, kept so it doesn't need repainting |
| Engine | The print shop that turns the photos into a picture on the glass |
| Isolate | A separate office with its own staff and its own filing cabinets |
| Platform channel | The mail room that sends letters to the city council (Android and iOS) |

If you remember the table, you'll remember the article.

## Part 1: Flutter is two programs stacked on top of each other

Flutter is split into a **framework**, written in Dart, and an **engine**, written mostly in C++.

```mermaid
flowchart TB
    subgraph FW["Framework (Dart): your code lives here"]
        W["Widgets: Material, Cupertino, your screens"]
        R["Rendering: layout and painting"]
        F["Foundation: animation, gestures, scheduling"]
    end
    subgraph EN["Engine (C++)"]
        I["Impeller: turns drawing commands into GPU work"]
        D["Dart runtime, text layout, platform channels"]
    end
    subgraph EM["Embedder (Kotlin/Java, Swift/Obj-C, C++)"]
        P["Android, iOS, web, desktop: the window, input events, vsync"]
    end
    FW --> EN --> EM
```

- The **framework** is a normal Dart package. You can open `widgets/framework.dart` in your IDE and read every line covered in this article. That's the most underrated way to learn Flutter.
- The **engine** rasterises (turns drawings into pixels), runs Dart, lays out text and talks to the GPU.
- The **embedder** is the thin platform-specific shell. On Android it's a `FlutterActivity` hosting a surface; on iOS it's a `FlutterViewController`. It hands the engine a surface to draw on, forwards touches, and delivers the **vsync** signal that says "draw the next frame now."

Flutter doesn't use the platform's buttons or text fields. It asks the OS for one blank surface and paints every pixel itself. That's why a Flutter button looks identical on Android and iOS, and why the framework has to do all the work in the rest of this article.

## Part 2: What runApp() actually does

```dart
void main() {
  runApp(const MyApp());
}
```

Simplified, `runApp` is three steps:

```dart
void runApp(Widget app) {
  final binding = WidgetsFlutterBinding.ensureInitialized();
  binding.attachRootWidget(binding.wrapWithDefaultView(app));
  binding.scheduleWarmUpFrame();
}
```

1. **`WidgetsFlutterBinding.ensureInitialized()`** creates the bindings: singletons that glue the framework to the engine. `WidgetsFlutterBinding` is a class built from mixins, each owning one job: `GestureBinding` (touch events), `SchedulerBinding` (frame callbacks), `ServicesBinding` (platform channels), `PaintingBinding` (image cache), `SemanticsBinding` (accessibility), `RendererBinding` (the render tree) and `WidgetsBinding` (the widget tree). It's also why you call `ensureInitialized()` yourself before using a plugin in `main()`: the plugin needs `ServicesBinding` to exist.
2. **`wrapWithDefaultView`** places your app inside a `View` for the device's screen, and **`attachRootWidget`** creates the root of the element tree from it.
3. **`scheduleWarmUpFrame`** draws the first frame immediately instead of waiting for the next vsync, so the first screen appears as soon as possible.

The company has opened its office and hired its managers. Now it needs blueprints.

## Part 3: The three trees

This is the most important idea in Flutter. Your code produces **one** tree. Flutter maintains **three**.

```mermaid
flowchart LR
    subgraph WT["Widget tree: blueprints"]
        W1["Center"] --> W2["Padding"] --> W3["Text"] --> W4["RichText"]
    end
    subgraph ET["Element tree: site managers"]
        E1["SingleChildRenderObjectElement"] --> E2["SingleChildRenderObjectElement"] --> E3["StatelessElement"] --> E4["MultiChildRenderObjectElement"]
    end
    subgraph RT["Render tree: the building"]
        R1["RenderPositionedBox"] --> R2["RenderPadding"] --> R4["RenderParagraph"]
    end
    W1 -.-> E1 -.-> R1
    W2 -.-> E2 -.-> R2
    W3 -.-> E3
    W4 -.-> E4 -.-> R4
```

Notice that `Text` has no render object. It's a `StatelessWidget` whose `build()` returns a `RichText`, and `RichText` is the widget that creates the `RenderParagraph`. Four widgets, four elements, but only three render objects.

### Widgets are blueprints

A widget is an **immutable description** of part of the UI. Every field is `final`. It has no position, no size, and no idea whether it's on screen.

```dart
class Greeting extends StatelessWidget {
  const Greeting({super.key, required this.name});
  final String name;

  @override
  Widget build(BuildContext context) => Text('Hello, $name');
}
```

Because widgets are just small immutable objects, creating thousands of them per frame is cheap. Dart's garbage collector is designed for exactly this: lots of short-lived objects that die young.

A blueprint costs a sheet of paper. Redrawing the whole set every time the client changes their mind is fine, as long as nobody tears down the house to match.

### Elements are the site managers

For every widget in the tree there is an **element**. Elements are the long-lived objects. They:

- hold the widget's place in the tree (parent and children),
- hold the `State` of a `StatefulWidget`,
- decide, when a new blueprint arrives, whether to **update** what's built or **replace** it.

You use elements every day without noticing. **`BuildContext` is an element.** The `context` passed to `build()` is literally the element for that widget, seen through a narrower interface. That's why `context` knows its place in the tree, and why `Theme.of(context)` can walk upwards to find the nearest `Theme`.

### RenderObjects are the building

Only some widgets produce a **RenderObject**: the ones that actually take up space or draw something (`Padding`, `Align`, `Text`, `Image`, `Opacity`, `CustomPaint`). RenderObjects do the expensive work:

- **layout:** work out their size and position their children,
- **paint:** draw themselves onto a canvas,
- **hit testing:** answer "did this tap land on me?"

Widgets like `StatelessWidget`, `StatefulWidget` and `InheritedWidget` produce an element but **no** render object. They only exist to compose other widgets. That's why the render tree is usually much smaller than the widget tree.

### A tiny widget that uses all three trees

The cleanest way to see the split is to write a widget that creates its own render object:

```dart
import 'dart:math' as math;
import 'package:flutter/widgets.dart';

// The blueprint: immutable configuration
class Square extends LeafRenderObjectWidget {
  const Square({super.key, required this.color});
  final Color color;

  @override
  RenderSquare createRenderObject(BuildContext context) => RenderSquare(color);

  @override
  void updateRenderObject(BuildContext context, RenderSquare renderObject) {
    renderObject.color = color; // reuse the building, update one property
  }
}

// The building: measures and paints
class RenderSquare extends RenderBox {
  RenderSquare(this._color);

  Color _color;
  set color(Color value) {
    if (value == _color) return;
    _color = value;
    markNeedsPaint(); // colour changed: repaint, but no relayout needed
  }

  @override
  void performLayout() {
    final side = math.min(constraints.maxWidth, constraints.maxHeight);
    size = constraints.constrain(Size.square(side.isFinite ? side : 100));
  }

  @override
  void paint(PaintingContext context, Offset offset) {
    context.canvas.drawRect(offset & size, Paint()..color = _color);
  }
}
```

`Square` gets a `LeafRenderObjectElement` for free. When you rebuild with `Square(color: blue)` instead of `Square(color: red)`, Flutter **doesn't** create a new `RenderSquare`. It calls `updateRenderObject`, which sets one field and marks the square for repaint. The wall stays up; it just gets a new coat of paint.

That's the whole trick of Flutter's performance: **blueprints are thrown away constantly, buildings are reused.**

## Part 4: Reconciliation, or how the site manager compares blueprints

When a widget rebuilds, its element receives a new widget for each child and must decide what to do. The heart of that decision is a single static method:

```dart
static bool canUpdate(Widget oldWidget, Widget newWidget) {
  return oldWidget.runtimeType == newWidget.runtimeType
      && oldWidget.key == newWidget.key;
}
```

Same type and same key: **update** the existing element (and its render object and `State`) with the new configuration. Otherwise: **throw away** the old element, its render object and its `State`, and build new ones.

![New blueprint, same house: three widgets are drawn, but the element keeps updating the one render object that is already built.](/writing/flutter-internals/people-flutter-1-rebuild.gif)

The full logic in `Element.updateChild` comes down to this table:

| | New widget is `null` | New widget is not `null` |
| --- | --- | --- |
| **No old child** | Nothing to do | Create a new element (`inflateWidget`) |
| **Old child exists** | Remove the old element | Same instance: skip entirely. `canUpdate`: update in place. Otherwise: replace |

That first case in the bottom-right cell, "same instance: skip entirely", is why **`const` matters**. A `const Text('Hi')` is the same object every time `build()` runs, so Flutter sees `identical(old, new)` and doesn't even look at that subtree. No comparison, no update, no rebuild of its children.

```dart
@override
Widget build(BuildContext context) {
  return Column(
    children: [
      const Header(),          // same instance every build: skipped
      Text('Count: $_count'),  // new instance: updated in place
    ],
  );
}
```

### Why keys exist

`canUpdate` only compares type and key. In a list of identical types, Flutter matches old and new children **by position**. That's fine until you reorder.

```dart
// Two stateful tiles, each with its own checkbox state
Column(children: [
  TodoTile(title: 'Write article'),
  TodoTile(title: 'Ship app'),
])
```

Swap the two tiles. The elements see a `TodoTile` where a `TodoTile` used to be, so `canUpdate` says "update in place." The titles move, but **each `State` stays in its old position**, and the checkboxes now belong to the wrong tasks.

Give each tile a key that identifies it:

```dart
Column(children: [
  for (final todo in todos)
    TodoTile(key: ValueKey(todo.id), title: todo.title),
])
```

Now `canUpdate` compares keys, the elements are matched to the right widgets wherever they move, and the state moves with them.

![Swapping two tiles: without keys the tick stays in its old position and the wrong task is ticked; with keys the state moves with its tile.](/writing/flutter-internals/people-flutter-2-keys.gif)

> **Which key?** `ValueKey(id)` for items with a stable ID, `ObjectKey(item)` when identity is the object itself, `UniqueKey()` to force a fresh element every build (rarely what you want). `GlobalKey` is special: it lets an element **move to a different parent** and keep its state, and lets you reach its `State` from outside. It's also expensive, because Flutter keeps a global registry of them. Use it sparingly.

## Part 5: What setState() actually does

This surprises people: `setState` doesn't rebuild anything. Simplified:

```dart
void setState(VoidCallback fn) {
  fn();                         // 1. run your change
  _element!.markNeedsBuild();   // 2. flag the element as dirty
}
```

And `markNeedsBuild` is roughly:

```dart
void markNeedsBuild() {
  if (dirty) return;            // already scheduled: calling setState twice is free
  _dirty = true;
  owner!.scheduleBuildFor(this); // add to the BuildOwner's dirty list
}
```

`scheduleBuildFor` adds the element to a list of dirty elements and, if this is the first dirty element, asks the engine for a new frame. **Nothing is rebuilt until that frame arrives.** Call `setState` ten times in one event handler and you still get one rebuild.

![Three setState calls, one rebuild: each call marks the widget dirty, and it is rebuilt once when the next frame arrives.](/writing/flutter-internals/people-flutter-3-setstate.gif)

When the frame arrives, `BuildOwner.buildScope` sorts the dirty elements **by depth** and rebuilds them top-down. Parents go first because rebuilding a parent might rebuild (or remove) the child anyway, and there's no point building a child twice.

Only the dirty element's subtree is rebuilt, and inside that subtree, `const` widgets and unchanged instances are skipped. That's why the most effective optimisation in Flutter is often just **moving `setState` lower in the tree**: split the part that changes into its own small `StatefulWidget`, and the rest of the screen is never touched.

### The State lifecycle

| Method | When it runs |
| --- | --- |
| `createState()` | The element is created |
| `initState()` | Once, right after the State is attached. No `context` lookups of inherited widgets yet |
| `didChangeDependencies()` | After `initState`, and again whenever an `InheritedWidget` you depend on changes |
| `build()` | Every time the element is dirty |
| `didUpdateWidget(old)` | The parent rebuilt and passed a new widget of the same type and key |
| `deactivate()` | Removed from the tree (it may be re-inserted in the same frame, for example with a `GlobalKey`) |
| `dispose()` | Removed for good. Cancel timers, streams and controllers here |

## Part 6: InheritedWidget, the office notice board

How does `Theme.of(context)` find the theme in O(1) instead of walking up a hundred ancestors?

Every element keeps a map from `InheritedWidget` type to the nearest element of that type above it. Each element simply copies its parent's map and, if it's an inherited element itself, adds itself. Looking up the nearest `Theme` is a map lookup.

```dart
static ThemeData of(BuildContext context) {
  final theme = context.dependOnInheritedWidgetOfExactType<_InheritedTheme>();
  return theme!.theme.data;
}
```

`dependOnInheritedWidgetOfExactType` does two things: it returns the widget, and it **registers this element as a dependent**. When the inherited widget is rebuilt with new data, it calls `updateShouldNotify(old)`. If that returns `true`, every dependent is marked dirty and rebuilt.

The office has a notice board in the hallway. Anyone who reads it signs a list next to it. When the notice changes, only the people on the list are told.

![Only the people on the list are told: when the theme changes to dark, the widgets that signed the notice board rebuild and the others don't.](/writing/flutter-internals/people-flutter-4-notice-board.gif)

This is the mechanism under `Provider`, `Riverpod`'s `ProviderScope`, `MediaQuery`, `Theme` and `Navigator`. It also explains a common performance bug: `MediaQuery.of(context)` registers a dependency on **all** of `MediaQueryData`, so your widget rebuilds when the keyboard opens even if you only wanted the screen width. `MediaQuery.sizeOf(context)` depends on the size alone.

## Part 7: Layout, constraints go down, sizes go up

Flutter lays out the whole tree in a **single pass**. The rule fits in one line:

> **Constraints go down. Sizes go up. Parent sets position.**

1. A parent passes **constraints** to each child: a minimum and maximum width and height (`BoxConstraints`).
2. The child picks a **size** inside those constraints and reports it back.
3. The parent decides where to **place** the child.

A child never knows its own position during layout, and it can't choose a size outside its constraints. Most layout surprises in Flutter come from forgetting that.

```dart
// Fills the whole screen, not 100 x 100
runApp(Container(width: 100, height: 100, color: Colors.red));

// 100 x 100, centred
runApp(Center(child: Container(width: 100, height: 100, color: Colors.red)));
```

The root of the app gives its child **tight** constraints: exactly the screen size. The container asks for 100 × 100, but a tight constraint leaves no choice, so it fills the screen. `Center` takes the tight screen constraints, fills the screen itself, and passes **loose** constraints (anything from 0 up to the screen size) down to its child. Now 100 × 100 is allowed.

![You asked for 100 by 100: at the root a tight constraint forces the full screen size, while inside Center a loose constraint gives exactly 100 by 100.](/writing/flutter-internals/people-flutter-5-constraints.gif)

The same rule explains the classic error **"Vertical viewport was given unbounded height."** A `Column` gives its children unbounded height so they can be as tall as they like. A `ListView` wants to be as tall as possible. Infinite height inside infinite height has no answer, so layout throws. `Expanded` fixes it by giving the list a bounded height: whatever space the column has left.

### Why layout is fast: relayout boundaries

When a render object changes size, its parent may need to re-lay out, and so on up the tree. To stop that spreading, a render object becomes a **relayout boundary** when its size can't affect its parent. That's true when any of these hold:

- its constraints are **tight** (its size is decided for it),
- its parent said it **doesn't use the child's size** (`parentUsesSize: false`),
- it's `sizedByParent` (its size depends only on the constraints).

`markNeedsLayout()` walks up only to the nearest boundary. A text field inside a fixed-size box can relayout 60 times a second without the rest of the screen noticing.

> **Intrinsics are the expensive exception.** `IntrinsicHeight` and `IntrinsicWidth` ask children "how tall would you be if..." *before* real layout. That's an extra pass over the subtree, and nested intrinsics multiply. Avoid them in lists.

## Part 8: Painting and layers

After layout, every render object knows its size and position. Now it paints.

Painting is a depth-first walk where each render object draws onto a `Canvas` through a `PaintingContext`. Nothing is drawn to the screen yet. The canvas **records** drawing commands into a `Picture`, and pictures are stored in a **layer tree**.

Painting the whole screen every frame would be wasteful, so Flutter uses **repaint boundaries**. A render object with `isRepaintBoundary = true` paints into its **own layer**. When something inside it calls `markNeedsPaint()`, only that layer is repainted. Everything outside is reused as-is.

```dart
Stack(
  children: [
    const ExpensiveBackground(),          // painted once
    RepaintBoundary(
      child: const CircularProgressIndicator(), // repaints every frame on its own
    ),
  ],
)
```

The spinner animates 60 times a second. Without the boundary, each frame repaints the background too. With it, the background's layer is kept and only the spinner's layer is redrawn.

Instead of repainting the whole house because a lamp flickered, the photographer keeps a photo of each room and only retakes the room with the lamp.

![The lamp flickers three times: with no boundary every room is repainted, while a RepaintBoundary repaints only the lamp's room.](/writing/flutter-internals/people-flutter-6-repaint-boundary.gif)

`ListView` items, routes and many animated widgets already get repaint boundaries automatically. Don't sprinkle them everywhere: every layer costs memory and compositing time. Add one when DevTools' **"Highlight repaints"** shows a large area flashing for a small change.

`Opacity`, `ClipRRect`, `ShaderMask` and `BackdropFilter` also create layers, and some of them need the GPU to render offscreen before blending. That's why animating an `Opacity` widget is more expensive than using `FadeTransition` or `AnimatedOpacity`, which can update a layer's opacity without repainting the child.

## Part 9: One frame, from vsync to glass

Now we can put the pieces in order. When the display signals vsync, the engine calls into the framework, which runs one frame:

```mermaid
sequenceDiagram
    participant D as Display
    participant E as Engine
    participant S as SchedulerBinding
    participant B as BuildOwner
    participant P as PipelineOwner
    participant R as Raster thread
    D->>E: vsync
    E->>S: handleBeginFrame
    Note over S: animation tickers advance
    E->>S: handleDrawFrame
    S->>B: buildScope (rebuild dirty elements)
    S->>P: flushLayout
    S->>P: flushCompositingBits
    S->>P: flushPaint
    S->>E: compositeFrame (layer tree to scene)
    S->>P: flushSemantics
    Note over S: post-frame callbacks run
    E->>R: rasterise the scene
    R->>D: pixels on screen
```

In code, the heart of it is `drawFrame`, simplified from `RendererBinding` and `WidgetsBinding`:

```dart
void drawFrame() {
  buildOwner!.buildScope(rootElement);  // 1. build dirty widgets
  pipelineOwner.flushLayout();          // 2. lay out dirty render objects
  pipelineOwner.flushCompositingBits(); // 3. work out which need their own layers
  pipelineOwner.flushPaint();           // 4. repaint dirty layers
  renderView.compositeFrame();          // 5. send the layer tree to the engine
  pipelineOwner.flushSemantics();       // 6. update the accessibility tree
  buildOwner!.finalizeTree();           // 7. unmount elements removed this frame
}
```

Each phase only touches what was marked dirty: `markNeedsBuild`, `markNeedsLayout`, `markNeedsPaint`. A frame where nothing changed does almost no work.

`handleBeginFrame` runs first and advances every `Ticker`, which is how `AnimationController` values change before the build phase reads them. `WidgetsBinding.instance.addPostFrameCallback` runs after the frame, which is why it's the right place to read a widget's size or scroll to a position.

### The 16 ms budget is really two budgets

On a 60 Hz display you have about 16 ms per frame; on 120 Hz, about 8 ms. But build, layout and paint happen on the **UI thread**, while turning the layer tree into GPU commands happens on the **raster thread**. The two work as a pipeline: while frame N is being rasterised, frame N+1 is already being built.

That gives you each thread's full budget, and it's why DevTools' performance view shows **two bars per frame**:

- **UI bar red:** your Dart code is too slow. Too much building, expensive layout (intrinsics), heavy work in `build()`.
- **Raster bar red:** the scene is too expensive to draw. Too many `saveLayer` calls (opacity, clips, shadows, blurs), huge images, complex paths.

Knowing which bar is red tells you which half of this article to reread.

## Part 10: The engine's threads, and Impeller

The engine runs on several task runners (threads):

| Thread | What it does |
| --- | --- |
| **Platform** | The app's main thread. Plugin code and platform messages run here |
| **UI** | Runs your Dart code: build, layout, paint, your business logic |
| **Raster** | Takes the layer tree and turns it into GPU commands |
| **IO** | Slow work like decoding images, so it doesn't block the others |

One recent change worth knowing: since Flutter 3.29, Android and iOS run Dart on the **platform thread** instead of a separate UI thread. That's what makes synchronous calls between Dart and native code possible without thread hopping. The rule that matters to you hasn't changed: **long-running Dart code still blocks your frames.**

### Impeller

The raster thread used to hand everything to **Skia**, the 2D graphics library also used by Chrome. Skia compiled GPU **shaders** (small programs the GPU runs) the first time each effect appeared on screen. Compiling a shader mid-animation takes longer than a frame, so the first run of a transition stuttered: the infamous **shader compilation jank**.

**Impeller**, Flutter's own renderer, fixes it by compiling all its shaders **when the app is built**, not while it runs. There's nothing left to compile at runtime, so first-run animations are as smooth as later ones. Impeller is the default on iOS and on modern Android devices (using Vulkan, with an OpenGL fallback).

The print shop used to mix a new ink the first time a colour was ordered, and the customer waited. Now every ink is mixed before the shop opens.

## Part 11: Dart's event loop and isolates

Your Dart code runs inside an **isolate**: a thread of execution with its **own memory**. Isolates never share objects. That's why Dart has no locks or data races between isolates: there's nothing shared to race on.

Each isolate runs an **event loop** with two queues:

- the **microtask queue**: very short work scheduled by completed futures and `scheduleMicrotask`, always drained first,
- the **event queue**: everything else: timers, I/O, taps, and frame callbacks from the engine.

```dart
void main() {
  print('1');
  Future(() => print('4'));          // event queue
  scheduleMicrotask(() => print('3')); // microtask queue: runs first
  print('2');
}
// Prints 1, 2, 3, 4
```

This is the key fact about `async`/`await` in Flutter: **`await` doesn't create a thread.** An `async` function runs on the same isolate as your UI. Awaiting a network call is fine, because the waiting happens outside Dart and the event loop stays free. But a heavy synchronous computation, like decoding a 5 MB JSON file, blocks the event loop, and no frame can be built until it finishes.

For CPU-heavy work, move it to another isolate:

```dart
final data = await Isolate.run(() => jsonDecode(hugeJsonString));
```

`Isolate.run` spawns an isolate, runs the function there, sends the result back and shuts the isolate down. Your UI isolate keeps building frames the whole time. (`compute()` from Flutter does the same thing.)

![Who opens the 5 MB of JSON: decoding on the UI isolate misses 14 frames, while Isolate.run hands it to another isolate and misses none.](/writing/flutter-internals/people-flutter-7-isolates.gif)

Isolates are separate offices. They can't read each other's filing cabinets; they can only send letters. Messages between isolates are normally **copied**. `Isolate.run` avoids that for its result by handing it back with `Isolate.exit`, which transfers the object instead of copying it, and `TransferableTypedData` does the same for large byte buffers you send yourself. For a deeper comparison of isolates and native threads, see my note on [Dart isolates vs Rust threads](/notes/dart-isolates-vs-rust-threads).

## Part 12: Talking to Android and iOS

Since Flutter draws its own UI, it needs a way to reach platform APIs like the camera, biometrics and secure storage.

### Platform channels

A `MethodChannel` sends a message from Dart to native code and gets an answer back:

```dart
const channel = MethodChannel('app/battery');

final level = await channel.invokeMethod<int>('getBatteryLevel');
```

```kotlin
MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "app/battery")
    .setMethodCallHandler { call, result ->
        when (call.method) {
            "getBatteryLevel" -> result.success(readBatteryLevel())
            else -> result.notImplemented()
        }
    }
```

Under the hood, the arguments are **serialised** into bytes with `StandardMessageCodec`, passed through the engine's binary messenger, decoded on the other side, and the reply goes back the same way. Every call is asynchronous and pays for encoding, decoding and a trip across threads. That's fine for occasional calls, but it adds up for anything you call thousands of times. **Pigeon** generates type-safe channel code for you, so you don't hand-write string method names.

### Dart FFI

For C-compatible native code, `dart:ffi` calls functions **directly**, with no serialisation and no message passing, and the call can be synchronous. It's how packages like `sqlite3` work, and it's what I used to build [Rodinia, a synchronous key-value store for Flutter with a Rust engine](/writing/building-rodinia-synchronous-kv-database-flutter-rust). The trade-off is that you work with raw memory and must keep calls short, because a slow synchronous FFI call blocks the UI just like slow Dart code does. My note on [sync FFI vs async](/notes/sync-ffi-vs-async) covers when each is the right choice.

### Platform views

When you really need a native widget (Google Maps, a WebView), a **platform view** embeds it inside the Flutter scene. It works, but the engine has to composite native and Flutter content together, which costs performance. Treat platform views as a last resort, not a building block.

## Part 13: How hot reload works

In **debug** builds, Dart runs on a **JIT** (just-in-time) compiler inside the Dart VM. When you save, the tooling sends only the changed libraries to the running VM, which swaps in the new code **while keeping every object in memory**. The framework then calls `reassemble()` and rebuilds the tree from the root.

Because objects survive, your `State` survives: the counter stays at 7, the form keeps its text. It also explains hot reload's limits:

- Code that already ran isn't re-run. Changes to `main()` or `initState()` don't apply until you hot restart.
- Changing a class's shape (for example, a generic type or turning a class into an enum) can't be patched in place, so you're asked to restart.

**Release** builds use **AOT** (ahead-of-time) compilation to native machine code instead. No VM compiler, no hot reload, much faster startup and execution. That's why you should never judge performance from a debug build: profile with `flutter run --profile` on a real device.

## Part 14: Symptoms, causes and fixes

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Whole screen rebuilds on every keystroke | `setState` high in the tree | Move state into a smaller widget; use `const` children |
| Checkbox state jumps to the wrong row after reordering | Matching by position | Give list items a `ValueKey` |
| Widget rebuilds when the keyboard opens | `MediaQuery.of(context)` dependency | `MediaQuery.sizeOf(context)` or another specific accessor |
| "Vertical viewport was given unbounded height" | Unbounded list inside a `Column` | Wrap the list in `Expanded` |
| UI bar red in DevTools | Heavy Dart work on the UI isolate | `Isolate.run` for parsing and crunching; simplify `build()` |
| Raster bar red in DevTools | Expensive layers: opacity, clips, blurs, shadows | `FadeTransition` instead of animated `Opacity`; fewer `saveLayer` effects |
| Large area flashes under "Highlight repaints" | Missing repaint boundary around an animation | `RepaintBoundary` around the animated part |
| Slow lists with complex rows | Intrinsic sizing or no item extent | Remove `IntrinsicHeight`; set `itemExtent` or `prototypeItem` |
| First animation stutters, later ones don't | Shader compilation (Skia) | Impeller (default on iOS and modern Android) |
| Freezes when calling native code in a loop | Platform channel overhead per call | Batch calls, or use FFI for hot paths |

## Putting it all together

Back to the construction company one last time:

- **Widgets** are blueprints: cheap, immutable, redrawn on every build.
- **Elements** are site managers: they keep `State`, compare blueprints with `canUpdate`, and decide what to update or replace. `BuildContext` is an element.
- **RenderObjects** are the building: they do layout and painting, and they're reused across rebuilds.
- **Layers** are photos of parts of the building, so unchanged parts don't need repainting.
- **The engine** rasterises the scene on its own thread, now with Impeller's precompiled shaders.
- **Isolates** are separate offices: no shared memory, so heavy work moves out and sends results back.
- **Platform channels** are the mail room; **FFI** is a direct phone line.

Seven rules to take with you:

1. `setState` marks dirty, the frame does the work. Keep `setState` as low in the tree as you can.
2. Use `const` constructors. An identical widget is skipped without comparison.
3. Give stateful list items stable keys.
4. Constraints go down, sizes go up, parent sets position.
5. Depend on the narrowest inherited data you need (`MediaQuery.sizeOf`, not `MediaQuery.of`).
6. Know which DevTools bar is red before you optimise: UI means Dart, raster means drawing.
7. `await` is not a thread. Move CPU-heavy work to an isolate.

### What's next

Everything here happens inside one isolate. The next article goes deeper into **state management under the hood**: how `ChangeNotifier`, `Provider` and Riverpod sit on top of the element tree and `InheritedWidget`, and why some of them rebuild far less than others.
