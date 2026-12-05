#!/usr/bin/env node
// ⚓ bin/ehentai.mjs — CLI entrypoint for the Asterwake-Ehentai harvester.
// Library lives in src/collector.mjs; this is the executable shell.
import { main } from '../src/collector.mjs';

main(process.argv).catch(e => { console.error(e); process.exit(1); });
