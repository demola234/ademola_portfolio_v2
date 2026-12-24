---
title: "System Design: Caching Is Easy Until the Data Changes"
excerpt: "Cache-aside, write-through vs write-back, TTLs vs deleting on change, cache stampedes, eviction and where to keep a cache, all explained with one shop attendant and a piece of paper on the counter."
date: "2026-12-24"
readMins: 8
tags: ["system-design", "caching", "performance", "backend"]
image_url: "/writing/caching/shop-caching-1-cache-aside.gif"
---

Your app is slow, so you add a cache. Now it's fast, and everybody is happy.

Then someone changes a price, and half of your users still see the old one.

That's the thing about caching. Saving a copy of your data is easy. Knowing when that copy is wrong is the hard part. There's a famous line from Phil Karlton about it: "There are only two hard things in Computer Science: cache invalidation and naming things."

Let's start with what a cache is, then get to the hard part.

## Think of it like a shop

Imagine a shop where all the prices are written in a big book at the back. Every time a customer asks for a price, the attendant walks to the back, opens the book, finds the item, and walks back to the counter.

After the tenth person asks for the price of the same bag of rice, the attendant gets tired and writes it on a piece of paper on the counter. Now the answer takes a second.

That piece of paper is a cache. The book is your database.

| At the shop | In your app |
| --- | --- |
| The price book at the back | Database |
| The paper on the counter | Cache |
| The price is on the paper | Cache hit |
| It isn't, so you walk to the back | Cache miss |
| The paper has an old price | Stale data |

And here's the problem. The owner changes the price of rice in the book, but nobody tells the attendant. The paper is now wrong, and the attendant is confidently giving people the wrong price.

Everything else in this article is about that piece of paper.

## Is it worth it?

Let's use some made-up numbers. Reading from the database takes 50 ms, and checking the cache takes 1 ms.

You get 100 requests, and 95 of them find what they need in the cache:

|  | How it adds up | Total |
| --- | --- | --- |
| No cache | 100 × 50 ms | 5,000 ms |
| With a cache | 100 × 1 ms + 5 × 50 ms | 350 ms |

That 95 out of 100 is called the **hit rate**. The database also went from 100 reads to 5, and that matters as much as the speed when you have a lot of users.

## Reading: check the paper first

The most common way to use a cache is called **cache-aside**, and it's exactly what the attendant does. Check the paper. If the price is there, use it. If it isn't, go to the book, then write the price on the paper for the next person.

![Cache-aside: the attendant checks the paper first. On a miss they walk to the price book, then write the price on the paper for the next customer.](/writing/caching/shop-caching-1-cache-aside.gif)

The first person to ask always waits. Everyone after that gets the fast answer.

The nice thing here is that you only save what people actually ask for. The catch is that the cache has no idea when the database changes. If nobody tells it, it keeps serving the old value.

## Writing: which one do you update first?

Reading was the easy part. When the price changes, there are now two places to update, the book and the paper.

**Write-through** means you update both before you say you're done. The cache and the database stay in step, but every write is slower because it waits for two things.

**Write-back** means you update the paper, say you're done, and copy it into the book later. Writes are really fast this way. But if someone spills water on the paper before you get to the book, that change is gone. In real life, that's your cache server crashing before it saves to the database.

![Write-through updates the paper and the book before confirming. Write-back updates only the paper, confirms, and copies to the book later, so a spill can lose the change.](/writing/caching/shop-caching-2-write-through-vs-write-back.gif)

So it depends on what you're saving. Losing a few likes on a post is probably fine. Losing someone's transfer isn't.

## So how does the cache find out it's wrong?

This is the hard part, and it's called **cache invalidation**. There are two common ways to do it.

**Give it an expiry time.** This is a **TTL** (time to live). You throw the paper away every hour and start a new one, whether the prices changed or not. It's simple, and you don't have to track anything. But if the price changes one minute after you wrote it down, you'll be wrong for the next 59 minutes.

**Delete it when the data changes.** The owner updates the book, then walks over and crosses the old price off the paper. The next person who asks sends the attendant back to the book, and they get the new price.

![With a TTL, customers keep seeing the old price until the paper expires. Deleting on change crosses the price off straight away, so the next customer gets the new one.](/writing/caching/shop-caching-3-ttl-vs-delete.gif)

Deleting sounds like the obvious winner, until the same data is saved in many places. Say a user changes their name. It might be cached in their profile, in every comment they wrote, and in a list of followers somewhere. Miss one, and you have a bug that only some people can see.

That's why many teams do both. They delete what they know about, and keep a TTL as a backup for whatever they missed.

Small tip: update the database first, then delete the cached copy. If you delete it first, someone can come in between, read the old value, and save it right back.

## When everybody runs to the back at once

This one is sneaky, because the cache works perfectly right until it doesn't.

Picture a very popular item. Hundreds of people are asking for it, and the paper is handling all of them. Then the paper expires. All of those people get a miss at the same moment, and every one of them goes to the database for the same thing.

This is a **cache stampede**, and it can take down a database that was doing fine a second ago.

The fix is to let one person go. The first request takes a **lock**, which is just a way of saying "I'm on it". Everyone else waits a little, and when the first one comes back with the answer, they all use it.

![Without a lock, every customer runs to the price book when the paper expires. With a lock, one goes to the book while the rest wait and share the answer.](/writing/caching/shop-caching-4-cache-stampede.gif)

Another simple fix is to not let everything expire at the same time. Instead of giving every item exactly 60 minutes, give one 57, another 63, and so on.

## What happens when the paper is full?

A cache is small compared to a database, so at some point it runs out of space and something has to go. The rule for choosing what goes is called the **eviction policy**.

The one you'll see most is **LRU** (least recently used). It removes whatever nobody has asked for in the longest time. If no one has asked for the price of candles since last month, that's the line you wipe off.

## Where do you keep it?

There isn't just one place. From closest to the user to furthest:

- **On the device.** Your browser or mobile app keeps its own copy. It's the fastest, but it only helps that one person.
- **On a CDN.** Servers around the world keep copies of things like images, close to the people asking for them.
- **Inside your server.** It's kept in the server's own memory. Very fast, but if you have five servers, you have five different papers.
- **In a shared cache, like Redis or Memcached.** All your servers read from the same one, so it's one short trip away, but everybody sees the same thing.

## Should you even cache it?

Before you add one, ask two questions.

**Is it read a lot more than it changes?** A product page or a user's profile, yes. Something that changes almost every time you read it, no, because you'll be throwing the paper away all day.

**Is it okay if it's a little old?** A like count that's one minute behind won't hurt anybody. The balance someone is about to spend from is different, so check that against the real thing.

If you get two yeses, cache it.

## If someone asks you in an interview

This is the short version:

1. Check the cache first. On a miss, read the database and save a copy (cache-aside).
2. Write to both for safety (write-through), or to the cache first for speed (write-back).
3. Use a TTL so nothing stays wrong forever.
4. Delete the cached copy when the data changes.
5. Protect popular items from a stampede with a lock or mixed expiry times.

Then say what happens when the cache is wrong, and for how long. That's usually the part they're waiting to hear.

So the next time you're about to add a cache, don't start with Redis. Start with one question: when this changes, who's going to tell the paper?
