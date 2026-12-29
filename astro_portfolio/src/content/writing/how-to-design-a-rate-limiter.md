---
title: "How to Design a Rate Limiter"
excerpt: "A rate limiter is a distributed counting problem disguised as an algorithm problem. Requirements, scale estimates, fixed window vs sliding window vs token bucket, an atomic Redis Lua script, sharding hot clients, and deciding when to fail open or closed."
date: "2026-12-28"
readMins: 10
tags: ["system-design", "rate-limiting", "redis", "backend"]
image_url: "/writing/rate-limiter/cover-design-board.png"
---

![Cover: a hand-drawn system design board for a rate limiter, with notes, architecture boxes and a token bucket chart](/writing/rate-limiter/cover-design-board.png)

A rate limiter is a distributed counting problem disguised as an algorithm problem.

The job sounds simple: let each client make a certain number of requests, and reject the rest quickly. On a single server, it is simple. You keep a counter in memory and check it on every request.

Now put 100 servers behind a load balancer. If each one counts on its own, a client with a limit of 100 requests per minute could get up to 10,000 through. The hard part is keeping one accurate, fast count that every server agrees on.

This article designs that system step by step, from the first questions to what happens when it fails.

## Start with the right questions

Four questions shape the whole design.

**What are we limiting: a user, an API key or an IP address?** IP limits break down when many people share one address, as they do behind an office network. API keys or user IDs are better for signed-in traffic. Login and registration happen before you know who the user is, so those need limits by IP address and username.

**Is the limit global or per endpoint?** A cheap read and an expensive write shouldn’t share a counter. Per-endpoint limits mean the endpoint has to be part of the key.

**How exact must the count be?** A perfect count needs coordination on every request, which adds latency. Accepting a small error opens up cheaper options.

**What happens to a rejected request?** Returning an error is quick and simple. Queuing the request for later is a different and much larger system.

For this design, the answers become these requirements:

- Each client gets a steady rate, such as 100 requests per minute, with small bursts allowed.
- Limits can differ by endpoint and by customer tier.
- Rejected requests get a `429 Too Many Requests` response straight away.
- The limit holds across every server, not just one.
- The check adds only a few milliseconds, because it runs on every request.

## Estimate the scale

Rough numbers tell you whether one machine is enough. Assume 5 million active clients, each making 10 requests per minute on average, across 10 limited endpoints.

| What | Calculation | Result |
| --- | --- | --- |
| Average traffic | 5M clients × 10 requests ÷ 60 seconds | about 833,000 requests/sec |
| Peak traffic | 2 × average | about 1.7M requests/sec |
| Counter storage | 5M clients × 10 endpoints × 100 bytes | about 5 GB |
| Redis instances at peak | 1.7M checks ÷ 100,000 per instance | at least 17, so plan for about 25 |

Every request needs one check, so the limiter carries the same load as the whole API.

Storage is the easy part, since 5 GB fits comfortably in memory. **Throughput is what forces you to spread the counters across many instances.**

The 2× peak and the 100,000 checks per second are planning assumptions. Benchmark your own scripts and hardware before you rely on them.

## Choose an algorithm

Four algorithms come up most often. They differ in what they store and how they treat bursts.

| Algorithm | What it stores | Strength | Weakness |
| --- | --- | --- | --- |
| Fixed window | One count per window | Simplest to build | Allows up to 2× the limit around a window boundary |
| Sliding window log | A timestamp per request | Exact | Memory grows with the limit |
| Sliding window counter | Counts for the current and previous windows | Close to exact, and cheap | Assumes requests were spread evenly |
| Token bucket | Token count and last refill time | Allows controlled bursts | Two settings to tune |

The fixed window problem is easiest to see with an example. With a limit of 100 per minute, a client can send 100 requests at 12:00:59 and another 100 at 12:01:00. That’s 200 requests in about a second, and no rule was broken.

![Animation: 100 requests arrive just before 12:01:00 and 100 more just after it, so 200 get through in one second without breaking either window's limit](/writing/rate-limiter/fixed-window-boundary.gif)

**This design uses a token bucket.** Picture a bucket that holds up to 20 tokens and refills at 100 tokens per minute. Each request takes one token. If the bucket is empty, the request is rejected.

![Animation: a burst drains a 20-token bucket and some requests are rejected, tokens refill at a steady rate while the client is quiet, and the next burst is allowed](/writing/rate-limiter/token-bucket.gif)

The two settings do different jobs:

- **Refill rate** sets the long-term average.
- **Bucket size** sets the largest burst.

That suits real traffic, where an app might fire several requests as a page loads and then go quiet. The cost is that the limit isn’t a strict cap per minute. A client that starts with a full bucket can make up to 120 requests in its first minute: 20 saved plus 100 refilled. If you need a strict cap, use a sliding window instead.

## Put the limiter at the gateway

The check belongs at the API gateway, before a request reaches any business logic.

![Architecture diagram: the API gateway sits between clients and app servers, checks a token in the Redis cluster, and caches limits from the policy database](/writing/rate-limiter/gateway-architecture.png)

Each request follows the same path:

1. The gateway identifies the client and builds a key from the client and endpoint.
2. It finds the matching policy in its local cache, which is refreshed from the policy database.
3. It asks Redis to take one token, in a single call.
4. If there was a token, the request goes to an app server. If not, the client gets a `429` with a `Retry-After` header saying how many seconds to wait.

Here is that path as I sketched it while working through the design:

![Hand-drawn request flow: request arrives at gateway, compute counter key, atomic check in Redis with Lua, then either token available and on to the app server, or no token and a 429 with Retry-After](/writing/rate-limiter/request-flow-sketch.png)

Because the counters live in Redis and not on any one server, it doesn’t matter which gateway handles the request.

There are two other places you could put the check. Limits in a client SDK are a courtesy, because nobody is forced to use your SDK. Limits inside each service allow finer control, but teams end up building the same thing in different ways. A good compromise is broad limits at the gateway, plus extra limits in the few services with very expensive operations.

> ⚠️ When you limit by IP address, don’t trust an address the client sends you. Use `X-Forwarded-For` only when your own proxy set it. Otherwise an attacker can invent a new address for every request.

## Store the bucket and check it atomically

Each bucket is one small Redis record:

```
key:   client_123:endpoint_orders
value: { tokens, last_refill_ts }
ttl:   slightly longer than a full refill
```

The expiry clears out idle clients. It’s safe because a bucket left alone that long would be full again anyway.

Policies live in a regular database, since they change rarely and must not be lost. Each one holds `client_id` or `tier`, `endpoint_key`, `bucket_size` and `refill_rate`.

### The race condition

Suppose a bucket has one token left, and two gateways handle requests from the same client at the same moment:

1. Gateway A reads 1 token.
2. Gateway B reads 1 token.
3. Both allow their request, and both write back 0.

Two requests got through on one token. Under heavy traffic this happens constantly, and the limit stops meaning much.

The fix is to make the read, the decision and the write a single step that nothing can interrupt. A fixed window can do this with Redis’s `INCR` command, which adds one and returns the new count. A token bucket also has to work out the refill, so it needs a short Lua script, which Redis runs from start to finish without interleaving other commands:

![Animation: with separate reads and writes, two gateways both allow a request on one token. With one atomic step, the second request gets a 429](/writing/rate-limiter/race-condition.gif)

```lua
-- KEYS[1] = bucket key
-- ARGV[1] = bucket_size, ARGV[2] = refill_rate (tokens per second)
local size = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])

local t = redis.call('TIME')
local now = tonumber(t[1]) + tonumber(t[2]) / 1000000

local bucket = redis.call('HMGET', KEYS[1], 'tokens', 'last_refill_ts')
local tokens = tonumber(bucket[1]) or size
local last = tonumber(bucket[2]) or now

-- Add the tokens earned since the last request, up to the bucket size
tokens = math.min(size, tokens + math.max(0, now - last) * rate)

local allowed, retry_after = 0, 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
else
  retry_after = math.ceil((1 - tokens) / rate)
end

redis.call('HSET', KEYS[1], 'tokens', tokens, 'last_refill_ts', now)
redis.call('EXPIRE', KEYS[1], math.ceil(size / rate) + 60)

return { allowed, math.floor(tokens), retry_after }
```

Nothing runs in the background to refill buckets. The script works out what each bucket has earned when the next request arrives. It also uses Redis’s clock, so gateways with slightly different clocks can’t disagree about the time.

The script needs Redis 5 or later, because it reads the time before it writes.

## Scale it and plan for failure

**Spread the counters.** Redis Cluster assigns each key to an instance by hashing it. Every bucket lives in one place, so its count stays correct, and the total load is shared.

**Watch for hot clients.** Sharding doesn’t help when one client sends a huge share of the traffic, because its bucket still sits on a single instance. For those clients, let each gateway take tokens in batches, such as 50 at a time, and spend them locally. You lose a little accuracy and make far fewer calls to Redis.

**Keep the check fast.** If a request has a total budget of 100 ms, the check should use no more than 2 to 5 ms. Keep Redis close to the gateways and set a short timeout, so a slow limiter can’t slow down the whole API.

### When Redis is unavailable

The limiter now sits in front of every request, so decide in advance what happens when it can’t answer. There are two basic choices:

- **Fail open:** allow the request. The API stays up, but it’s unprotected.
- **Fail closed:** reject the request. The API is protected, but a limiter problem becomes a full outage.

The right choice depends on the endpoint. For something like `/orders`, fail open. Turning away every customer is worse than a short period without limits. Have each gateway apply a rough in-memory limit in the meantime, so there’s still some protection.

For `/login`, fail closed or fall back to a very strict local limit. Here the limiter is a security control that slows down password guessing, and an attacker would benefit from the gap.

## What to remember

- Share the count, or every server will enforce its own limit.
- Do the arithmetic early. It tells you whether you need one Redis instance or 25.
- Pick the algorithm by how you want to treat bursts.
- Make the check and the update one atomic step.
- Decide how each endpoint behaves when the limiter is down, before it happens.

To take the design further, try this: your gateways run in three regions, and a client has one global limit of 100 requests per minute. Where should the counter live, and what do you give up with each answer?
