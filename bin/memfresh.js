#!/usr/bin/env node
// NO_COLOR wins over FORCE_COLOR in memfresh; dropping FORCE_COLOR first also stops Node printing
// its own "NO_COLOR is ignored" warning when both are set.
if (process.env.NO_COLOR) delete process.env.FORCE_COLOR;
const { main } = await import('../src/cli.js');

process.exitCode = await main(process.argv.slice(2));
