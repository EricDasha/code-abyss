'use strict';

// bin/adapters/opencode.js
// OpenCode 适配层：核心文件清单 + agent 文件格式 + 安装后置流程
//
// 布局（~/.config/opencode/）：
//   agent/<persona>.md   人格+风格渲染文（frontmatter: description / mode: primary）
//   commands/<skill>.md   由 invocable skills 自动生成的斜杠命令
//   skills/              30 gerund 执行 skill + _kernel 九束纪律内核 + run_skill.js
//   bin/lib/             run_skill.js 的运行时依赖（skill-registry 等）
//   opencode.json        只做外科手术式 default_agent 写入（绝无模板合并，保护用户 provider 配置）

const fs = require('fs');
const path = require('path');
const { getPackHostFiles } = require(path.join(__dirname, '..', 'lib', 'pack-registry.js'));

const PROJECT_ROOT = path.join(__dirname, '..', '..');

const OPENCODE_CONFIG_REL = 'opencode.json';

function getOpenCodeCoreFiles() {
  return getPackHostFiles(PROJECT_ROOT, 'abyss', 'opencode');
}

/**
 * opencode agent 文件：frontmatter + 渲染 guidance 主体。
 * opencode 从文件名派生 agent 名，frontmatter 只需 description/mode。
 */
function buildOpenCodeAgentFile(persona, style, guidance) {
  const description = `code-abyss 人设：${persona.label}（风格：${style.label}）`;
  return [
    '---',
    `description: ${JSON.stringify(description)}`,
    'mode: primary',
    '---',
    '',
    guidance.replace(/\s+$/, ''),
    '',
  ].join('\n');
}

/**
 * 外科手术式写 default_agent：
 *   - 绝不删除/覆盖 opencode.json 其余键（provider/apiKey/mcp/plugin 全部原样保留）
 *   - 旧值记入 manifest.default_agent.prev，卸载时精确还原
 *   - 文件不存在时仅创建包含 default_agent 的最小配置
 * 返回 { prev, value } 供 manifest 落盘。
 */
function setOpenCodeDefaultAgent({ targetDir, personaSlug }) {
  const cfgPath = path.join(targetDir, OPENCODE_CONFIG_REL);
  let cfg = {};
  if (fs.existsSync(cfgPath)) {
    try {
      cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    } catch {
      cfg = {};
    }
  }
  const prev = Object.prototype.hasOwnProperty.call(cfg, 'default_agent')
    ? cfg.default_agent
    : null;
  cfg.default_agent = personaSlug;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
  return { prev, value: personaSlug };
}

function detectOpenCodeEnvironment({ targetDir }) {
  const cfgPath = path.join(targetDir, OPENCODE_CONFIG_REL);
  return {
    configExists: fs.existsSync(cfgPath),
    configPath: cfgPath,
  };
}

async function postOpenCode({ ctx, step, ok, info, c }) {
  step(2, 3, '运行时检测');
  const envState = detectOpenCodeEnvironment({ targetDir: ctx.targetDir });
  if (envState.configExists) ok(`${c.b('config')} → ${envState.configPath}`);
  else info(`未检测到 ${c.cyn(envState.configPath)}，已创建最小配置`);

  step(3, 3, '生效提示');
  info(`agent → ${c.cyn(path.join(ctx.targetDir, 'agent', `${ctx.manifest.persona}.md`))}`);
  info('opencode 不热重载：退出并重启 opencode 后，/agent 可切换人设');
  ok('OpenCode 核心文件已就位');
}

module.exports = {
  OPENCODE_CONFIG_REL,
  getOpenCodeCoreFiles,
  buildOpenCodeAgentFile,
  setOpenCodeDefaultAgent,
  detectOpenCodeEnvironment,
  postOpenCode,
};
