# vendor

`unagents-messenger-core-0.14.0-79c0fae.tgz` is a stopgap copy of `@unagents/messenger-core` 0.14.0, kept here until it is published to npm.

- Source repo: http://192.168.1.202/gitea/unagents/agent-messenger.git (mirror: https://github.com/unagents/agent-messenger)
- Branch: feature/core-release
- SHA: 79c0fae77d8d41ce0f5fde4e4ec7b1a575796fff

## How it was made

```sh
git clone -b feature/core-release http://192.168.1.202/gitea/unagents/agent-messenger.git am
cd am
npm ci --prefer-offline --no-audit --no-fund
npm run build -w packages/protocol && npm run build -w packages/core
cd packages/core && npm pack
```

## Removal

Once `@unagents/messenger-core` is published to npm, switch the dependency to the npm version and delete this directory.
