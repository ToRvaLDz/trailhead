# Contributing to trailhead

## Running the published installer from a checkout

Inside a trailhead checkout, the bare command fails:

```bash
npx @marcomigozzi/trailhead
# trailhead: command not found
```

The cause: a name-only spec makes npx look for a package of that name in the local project tree, and the checkout itself is named `@marcomigozzi/trailhead`, so npx treats it as already installed. A project's own `bin` is never linked into its `node_modules/.bin`, so the `trailhead` command does not exist there.

To run the published package, add a tag, which forces the registry lookup:

```bash
npx -y @marcomigozzi/trailhead@latest
```

Alternatively, run the bare command from a directory outside the checkout.

To run the checkout's own code instead, use the local entry point (same flags as the published installer):

```bash
node bin/trailhead.js
```
