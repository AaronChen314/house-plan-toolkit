// 宿主层：CLI 命令分发器。供 bin/space.mjs 与同进程测试共用，避免单测高频起子进程。
import path from 'node:path';
import {createArgs} from './args.mjs';
import {pluginsEnabled} from '../contracts/plugins.mjs';
import {findCommand, helpText, validateCommands} from './registry.mjs';
import {ROOT} from '../root.mjs';

/** 分发单次 CLI 调用，返回退出码。 */
export async function dispatchCli(argv = [], {
  print = (line) => console.log(line),
  error = (line) => console.error(line),
  root = ROOT,
  env = process.env
} = {}) {
  const tokens = [...argv];
  const name = tokens.shift();

  if (!name || name === 'help' || name === '--help' || name === '-h') {
    print(helpText());
    return 0;
  }

  const problems = validateCommands();
  if (problems.length) {
    error('命令注册表不一致：');
    for (const p of problems) error('  ' + p);
    return 1;
  }

  const command = findCommand(name);
  if (!command) {
    print(helpText());
    return 1;
  }

  // 插件默认关闭：只在显式开启时加载，加载失败只提示、不影响内置能力。
  if (pluginsEnabled(env.SPACE_PLUGINS)) {
    const {initPlugins} = await import('../capabilities/index.mjs');
    const at = tokens.indexOf('--project');
    const projectFile = at >= 0 ? tokens[at + 1] : undefined;
    const state = await initPlugins({projectDir: projectFile ? path.dirname(path.resolve(projectFile)) : undefined});
    for (const problem of state.problems) error(`插件：${problem}`);
  }

  const prevExitCode = process.exitCode;
  process.exitCode = 0;
  try {
    const args = createArgs(tokens);
    await command.run(args, {print, error, root});

    // 剩余参数说明有未识别的输入；透传命令自己消费，其余命令不静默忽略。
    if (!command.forward && args.rest.length) {
      error(`未识别的参数：${args.rest.join(' ')}`);
      return 1;
    }
    return process.exitCode || 0;
  } catch (e) {
    error('Error: ' + e.message);
    return 1;
  } finally {
    process.exitCode = prevExitCode;
  }
}

/** 供测试在同进程内调用 CLI，返回与 spawnSync 兼容的 {status, stdout, stderr}。 */
export async function runCli(argv = [], {env} = {}) {
  const out = [];
  const err = [];
  const saved = {};
  if (env) {
    for (const [k, v] of Object.entries(env)) {
      saved[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  try {
    const status = await dispatchCli(argv, {
      print: (line = '') => out.push(String(line)),
      error: (line = '') => err.push(String(line)),
      env: process.env
    });
    return {
      status,
      stdout: out.length ? `${out.join('\n')}\n` : '',
      stderr: err.length ? `${err.join('\n')}\n` : ''
    };
  } finally {
    if (env) {
      for (const [k, prev] of Object.entries(saved)) {
        if (prev === undefined) delete process.env[k];
        else process.env[k] = prev;
      }
    }
  }
}
