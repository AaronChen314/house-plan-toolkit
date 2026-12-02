#!/usr/bin/env node
// 宿主层：只做分发。分发逻辑在 src/cli/dispatch.mjs，命令实现在 src/cli/commands/。
import {dispatchCli} from '../src/cli/dispatch.mjs';

const code = await dispatchCli(process.argv.slice(2));
if (code) process.exitCode = code;
