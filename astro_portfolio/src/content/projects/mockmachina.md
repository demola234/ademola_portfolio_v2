---
title: "MockMachina"
subtitle: "One API contract in git: your mock server, your tests and your PR check"
description: "A local-first CLI that turns an API contract kept in your repo into a running mock server, test fixtures and a pull request check for breaking changes. Build the app before the backend exists. Free, local and no account needed."
tags: ["CLI", "API Mocking", "Contract Testing", "Dev Tools", "CI"]
category: "tool"
order: 0
website: "https://mockmachina.demola.dev"
---

## The Problem

Frontend and mobile teams spend days waiting for a backend. When the API finally arrives, it rarely behaves like the screens expect: empty lists, slow responses, declined cards and expired sessions all show up for the first time in production. Hand-rolled mocks drift away from the real API, and nothing tells you when a backend change breaks a field the app reads.

## What It Does

MockMachina keeps the API contract in your repository, in a `.mockmachina/` folder of plain YAML and JSON you can read, diff and review like any other code. That one contract feeds everything:

- **Mock server.** `mockmachina init` then `mockmachina start` gives you a mock on `localhost:4001`, with a dashboard at the same address. Point your app's base URL at it and keep building.
- **States, not just responses.** Each route has named states such as success, empty, unauthorized, not found and declined. Switch states from the dashboard and the app gets the new one on its next request.
- **Your tests.** Tests run against the same contract, locally and in CI.
- **Pull request check.** Rename a field the app reads and the check fails until a frontend owner approves the change.

## Highlights

- **Protocols:** plain HTTP, WebSocket, SSE and gRPC. Works with any client, including React, Next.js, Flutter, React Native, Swift, Kotlin, Vue, Angular, Svelte, Postman and curl.
- **Coverage:** shows which states your app has never displayed, so you find the missing "declined card" screen before your users do.
- **Hosted mocks:** deploy the mock to its own subdomain, with a preview for every pull request, so phones and CI can reach it off your laptop.
- **Draft with AI:** describe an endpoint in a sentence and get routes and states drafted for review. Nothing merges without you.
- **Import and verify:** bring in OpenAPI, Swagger, Postman or proto files as drafts. When the backend ships, verify it against the same contract.

## Install

```bash
# macOS, Linux
brew install demola234/tap/mockmachina

# Windows
scoop bucket add demola234 https://github.com/demola234/scoop-bucket
scoop install mockmachina

# Docker
docker run --rm -p 4001:4001 -v "$PWD/.mockmachina:/mock/.mockmachina" ghcr.io/demola234/mockmachina
```

Everything that runs on your machine is free for any team size. You only sign in for cloud URLs, shared specs and organisations.
