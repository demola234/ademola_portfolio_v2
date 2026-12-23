---
title: "System Design: What Actually Happens When You Type a URL and Hit Enter"
excerpt: "DNS, TCP, TLS and HTTP explained with one office-visit analogy: where the round trips go, why new connections make apps slow, and how keep-alive, HTTP/2, CDNs and connection pools fix it."
date: "2026-12-24"
readMins: 8
tags: ["system-design", "networking", "http", "performance"]
image_url: "/writing/what-happens-url/1-whole-journey.gif"
---

You type a URL, hit enter, and the page shows up. It feels like one thing happened.

It wasn’t one thing. Before the server even saw your request, your browser had to find out where the server lives, call it, and agree on a secret way of talking to it. All of that takes time, and any part of it can fail.

This is also a very common system design interview question: “walk me through what happens when a user hits your API”. So let’s walk through it, slowly, and I’ll explain the big words as we meet them.

## Think of it like visiting an office

Say you want to ask a company one question, and their office is in a huge building you’ve never been to.

You ask reception which floor they’re on. You go up and knock, and someone answers. They show you some ID so you know you’re in the right office, and you both step into a private room. Now you can finally ask your question.

Here’s how that maps to the web:

| At the office | On the web |
| --- | --- |
| Asking reception for the floor | DNS |
| Knocking and getting an answer | TCP handshake |
| Checking ID and going somewhere private | TLS handshake |
| Asking your question | HTTP request |
| Getting your answer | HTTP response |

Now imagine going back downstairs and starting all over again for your second question. Keep that in mind because many slow apps do exactly that.

![You type a URL, then DNS, TCP and TLS happen before the HTTP request goes out. The server does its work, the response comes back and the browser draws the page.](/writing/what-happens-url/1-whole-journey.gif)

## First, what’s a round trip?

A **round trip** is one message going out and the reply coming back. You say something, you wait, you hear back.

I’m starting here because most of the waiting in this article is round trips. If your server is far away, each one costs more, and no amount of clean code changes that.

## Step 1: DNS, where does this server live?

Computers don’t find each other with names like `demola.dev`. They use IP addresses, which are just numbers. **DNS** is the system that turns names into numbers, a bit like the contacts app on your phone.

Your browser tries the easy options first. Did I look this up recently? No? Does the operating system remember it? If nobody remembers, it asks a **resolver**, a server whose whole job is finding these answers. Your internet provider usually gives you one, but there are public ones too, like Google’s 8.8.8.8 and Cloudflare’s 1.1.1.1.

If the resolver doesn’t know either, it asks around. The root servers tell it who handles `.dev`. The `.dev` servers tell it who handles `demola.dev`. That last server has the actual answer.

![The browser, the operating system and the resolver are checked in turn. If none of them remembers the IP address, the resolver asks a root server, the .dev server and then demola.dev's name server.](/writing/what-happens-url/2-dns-lookup.gif)

That’s a lot of asking, so the answer gets saved for a while. How long is decided by a number called the **TTL** (time to live). It’s also why you can change your domain settings and still see the old site for some time: someone along the way is still holding on to the old answer.

## Step 2: TCP, hello, can you hear me?

Now we have an address, so we can call the server. **TCP** is what ensures everything we send arrives and in the right order. Before it carries any data, both sides do a quick check called the three-way handshake:

1. **SYN**: “Hello, can you hear me?”
2. **SYN-ACK**: “Yes, I can hear you. Can you hear me?”
3. **ACK**: “Yes. Let’s talk.”

It’s how most phone calls with bad network start.

It’s three messages, but you only wait for one round trip. Once your browser sends the last ACK, it can continue without waiting for a reply.

## Step 3: TLS, are you really who you say you are?

We’re connected, but anyone sitting between you and the server could read what you’re sending. You don’t want that for a password or a bank transfer. **TLS** fixes it, and it’s the S in HTTPS.

Two things happen here. The server shows a **certificate**, which is basically an ID card signed by an organisation your browser already trusts. Then both sides agree on a secret key, and everything after that is scrambled with it.

This adds one more round trip on the newer version (TLS 1.3) and two on the older one (TLS 1.2).

![Messages between the browser, the DNS resolver and the server: the DNS lookup, the TCP handshake, the TLS handshake, then the HTTP request and response.](/writing/what-happens-url/3-browser-and-server.gif)

Look at how far down the HTTP request is. That’s the part we usually think of as “the request”.

## Step 4: HTTP, finally asking the question

The request itself is quite simple. It has:

- **A method**, what you want to do. `GET` to read something, `POST` to send something.
- **A path**, what you want it from, like `/writing`.
- **Headers**, extra details like your login token or the type of data you’re sending.
- **A body**, the actual data, if you’re sending any.

The server reads it, does its work (maybe talks to a database) and replies with a status code, some headers and usually a body. 200 means it worked, 404 means it couldn’t find what you asked for, and 500 means something broke on their side.

Then the browser takes what came back and draws the page.

By the way, none of this is only for browsers. Your mobile app does the same thing when it calls an API, and so does one backend service calling another. Whoever is asking is the **client**.

## Why is my app slow then?

Let’s put numbers on it. These are made up to keep the maths easy: one round trip takes 50 ms, DNS is already saved, and the server replies instantly.

A brand-new connection requires three round trips: one for TCP, one for TLS, and one for the request. That’s 150 ms, and only 50 ms of it was your actual question.

Now make 10 requests, one after the other:

|  | How it adds up | Total |
| --- | --- | --- |
| New connection every time | 10 × 150 ms | 1,500 ms |
| Same connection reused | 100 ms setup + 10 × 50 ms | 600 ms |

Same server, same code, same 10 requests. One of them just keeps going back down to reception.

![Ten requests take 1,500 ms with a new connection every time and 600 ms with one reused connection.](/writing/what-happens-url/4-new-vs-reused-connection.gif)

So before you start rewriting your backend, check where the time is going. You could spend a week making a query faster when the real problem is that your app opens a new connection for every call.

## How do we make it faster?

You either make fewer trips or make each trip shorter.

**Keep the connection open.** This is called keep-alive. You do the handshakes once and send many requests through the same connection. Most HTTP clients do this for you, as long as you don’t create a new client for every request. That one is easy to miss.

**Send many requests at once.** HTTP/2 lets a single connection carry multiple requests simultaneously, so a page with 80 images doesn’t need 80 connections. HTTP/3 goes further: it replaces TCP with a protocol called QUIC, which combines connection and security steps.

**Move closer.** A **CDN** keeps copies of your files on servers around the world. Someone in Lagos can retrieve your images from a nearby server instead of waiting on one in the US.

**Do the same on the backend.** Opening a database connection is expensive too, so servers keep a few open and share them between requests. That’s a **connection pool**, and it’s the same idea as keep-alive.

## One more thing: the server forgets you

HTTP is **stateless**. Every request is treated like the first time you’ve met, which is why your app sends its token with every call.

It sounds annoying, but it’s really useful. If no server has to remember you, any server can answer you. So when one server can’t handle the traffic, you add another one and share the requests between them. You’ll see this again anytime people talk about scaling.

## If someone asks you in an interview

This is the short version:

1. DNS maps a name to an IP address.
2. TCP opens a reliable connection.
3. TLS verifies who the server is and encrypts the connection.
4. HTTP sends the request and brings back the response.
5. You keep the connection open so you don’t pay for steps 2 and 3 again.

Then talk about what you’d do when it’s slow. Fewer trips, shorter trips.

Next time a page takes forever to load, open the network tab in your browser’s dev tools and click on a request. You’ll see most of these steps there, each with its own time. It’s a nice way to find out who’s really wasting your time.
