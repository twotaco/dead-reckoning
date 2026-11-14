# MCP registry

Status: proposed

## The epic

This is for developers who build or use MCP servers. A developer who has built an MCP can publish its definition to an open registry and share it. Another developer can find that MCP, see what it needs, and add it to their own MCP client without hunting through repos and READMEs for the launch command.

The registry stores definitions only: the metadata and configuration that describe how to launch an MCP, not its code. Everything runs on the user's own machine. That keeps the registry small and open source, and it limits the trust problem to what a definition asks for and who published it. Nothing is built yet, so the definition format comes first and the other stories build on it.

## Not in this epic

- Hosting or running MCPs for users.
- Storing MCP code or packages. Definitions point to code that lives elsewhere.
- Payments, ratings and paid listings.
- Tooling that generates or scaffolds MCPs.

## Stories

- Definition format — planned
- Publish — planned
- Browse and search — planned
- Install — planned
- Accounts and ownership — planned
- Safety basics — planned
