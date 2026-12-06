// bin/lib/lifecycle/core-install.js
// 安装核心流程：编排 4 个 target 的产物拷贝、命令生成、pack 调度、settings 合并、manifest 落盘
//
// 单一 deps 对象注入所有依赖；避免参数列表爆炸：
//   constants:  HOME, PKG_ROOT, VERSION
//   adapters:   getClaudeCoreFiles/getCodexCoreFiles/getGeminiCoreFiles/getOpenClawCoreFiles,
//               cleanupLegacyCodexRuntime, resolveOpenClawRuntime
//   gstack:     installGstackClaudePack, installGstackCodexPack, installGstackGeminiPack
//   style:      renderGeminiContext, renderCodexAgents, readPersonaContent
//   skill:      collectInvocableSkills
//   helpers:    resolveManagedRootDir, backupManagedPathIfExists, pruneLegacyCodexSettings,
//               pushManifestEntry, pushPackReport, resolveEffectivePackSource
//   commands:   generateCommandContent, generateGeminiCommandContent,
//               CLAUDE_COMMAND_TARGET, GEMINI_COMMAND_TARGET
//   utils:      rmSafe, copyRecursive
//   ui:         step, ok, warn, info, fail, c

const fs = require('fs');
const path = require('path');

const { installGstackPack } = require('../gstack/installer');
const { stripAbyssHooks } = require('../abyss-integration');
const { writeInjectArtifact, stripInjectArtifact, INJECT_REL_PATH } = require('../inject-plane');

function createInstallCore(deps) {
  const {
    HOME, PKG_ROOT, VERSION,
    getClaudeCoreFiles, getCodexCoreFiles, getGeminiCoreFiles, getOpenClawCoreFiles, getOpenCodeCoreFiles,
    cleanupLegacyCodexRuntime, resolveOpenClawRuntime,
    installGstackClaudePack, installGstackCodexPack, installGstackGeminiPack,
    renderGeminiContext, renderCodexAgents, renderOpenCodeAgents, readPersonaContent,
    buildOpenCodeAgentFile, setOpenCodeDefaultAgent,
    collectInvocableSkills,
    resolveManagedRootDir, backupManagedPathIfExists, pruneLegacyCodexSettings,
    pushManifestEntry, pushPackReport, resolveEffectivePackSource,
    generateCommandContent, generateGeminiCommandContent, generateOpenCodeCommandContent,
    CLAUDE_COMMAND_TARGET, GEMINI_COMMAND_TARGET, OPENCODE_COMMAND_TARGET,
    rmSafe, copyRecursive, shouldSkip,
    step, ok, warn, info, fail, c,
  } = deps;

  // 老路径自动迁移（θ 去人格化）：v3 把 .sage-* 改为 .code-abyss-*
  // 在 install 开始时检测旧路径并 silently rename，用户无感知。
  function migrateLegacyPaths(targetDir, infoFn) {
    const oldBackup = path.join(targetDir, '.sage-backup');
    const newBackup = path.join(targetDir, '.code-abyss-backup');
    if (fs.existsSync(oldBackup) && !fs.existsSync(newBackup)) {
      fs.renameSync(oldBackup, newBackup);
      if (infoFn) infoFn('迁移: .sage-backup → .code-abyss-backup');
    }

    const oldUninstall = path.join(targetDir, '.sage-uninstall.js');
    const newUninstall = path.join(targetDir, '.code-abyss-uninstall.js');
    if (fs.existsSync(oldUninstall)) {
      // 老脚本会被新版覆盖；先删，让 install 流程末尾正确写入新路径
      try { fs.unlinkSync(oldUninstall); } catch { /* idempotent */ }
      if (!fs.existsSync(newUninstall) && infoFn) {
        infoFn('迁移: .sage-uninstall.js → .code-abyss-uninstall.js');
      }
    }
  }

  function installGeneratedArtifacts(skillsSrcDir, targetDir, backupDir, manifest) {
    const skills = collectInvocableSkills(skillsSrcDir);
    if (skills.length === 0) return 0;
    const rootName = manifest.target || 'claude';

    const installDir = path.join(targetDir, CLAUDE_COMMAND_TARGET.dir);
    fs.mkdirSync(installDir, { recursive: true });

    let totalFiles = 0;

    skills.forEach((skill) => {
      const names = [skill.name, ...(skill.aliases || [])];
      names.forEach((cmdName) => {
        const fileName = `${cmdName}.md`;
        const destFile = path.join(installDir, fileName);
        const relFile = path.posix.join(CLAUDE_COMMAND_TARGET.dir, fileName);

        if (fs.existsSync(destFile)) {
          const backupSubdir = path.join(backupDir, rootName, CLAUDE_COMMAND_TARGET.dir);
          fs.mkdirSync(backupSubdir, { recursive: true });
          fs.copyFileSync(destFile, path.join(backupSubdir, fileName));
          pushManifestEntry(manifest.backups, rootName, relFile);
          info(`备份: ${c.d(relFile)}`);
        }

        const content = generateCommandContent(skill, skill.relPath, skill.runtimeType);
        fs.writeFileSync(destFile, content);
        pushManifestEntry(manifest.installed, rootName, relFile);
        totalFiles++;
      });
    });

    ok(`${CLAUDE_COMMAND_TARGET.dir}/ ${c.d(`(自动生成 ${totalFiles} 个 ${CLAUDE_COMMAND_TARGET.label})`)}`);
    return skills.length;
  }

  function installGeneratedCommands(skillsSrcDir, targetDir, backupDir, manifest) {
    return installGeneratedArtifacts(skillsSrcDir, targetDir, backupDir, manifest);
  }

  function installGeneratedGeminiCommands(skillsSrcDir, targetDir, backupDir, manifest) {
    const skills = collectInvocableSkills(skillsSrcDir);
    if (skills.length === 0) return 0;

    const installDir = path.join(targetDir, GEMINI_COMMAND_TARGET.dir);
    fs.mkdirSync(installDir, { recursive: true });
    let totalFiles = 0;

    skills.forEach((skill) => {
      const names = [skill.name, ...(skill.aliases || [])];
      names.forEach((cmdName) => {
        const fileName = `${cmdName}.toml`;
        const destFile = path.join(installDir, fileName);
        const relFile = path.posix.join(GEMINI_COMMAND_TARGET.dir, fileName);

        if (fs.existsSync(destFile)) {
          const backupSubdir = path.join(backupDir, 'gemini', GEMINI_COMMAND_TARGET.dir);
          fs.mkdirSync(backupSubdir, { recursive: true });
          fs.copyFileSync(destFile, path.join(backupSubdir, fileName));
          pushManifestEntry(manifest.backups, 'gemini', relFile);
          info(`备份: ${c.d(relFile)}`);
        }

        const content = generateGeminiCommandContent(skill, skill.relPath, skill.runtimeType);
        fs.writeFileSync(destFile, content);
        pushManifestEntry(manifest.installed, 'gemini', relFile);
        totalFiles++;
      });
    });

    ok(`${GEMINI_COMMAND_TARGET.dir}/ ${c.d(`(自动生成 ${totalFiles} 个 ${GEMINI_COMMAND_TARGET.label})`)}`);
    return totalFiles;
  }

  function installGeneratedOpenCodeCommands(skillsSrcDir, targetDir, backupDir, manifest) {
    const skills = collectInvocableSkills(skillsSrcDir);
    if (skills.length === 0) return 0;
    const rootName = manifest.target || 'opencode';

    const installDir = path.join(targetDir, OPENCODE_COMMAND_TARGET.dir);
    fs.mkdirSync(installDir, { recursive: true });
    let totalFiles = 0;

    skills.forEach((skill) => {
      const names = [skill.name, ...(skill.aliases || [])];
      names.forEach((cmdName) => {
        const fileName = `${cmdName}.md`;
        const destFile = path.join(installDir, fileName);
        const relFile = path.posix.join(OPENCODE_COMMAND_TARGET.dir, fileName);

        if (fs.existsSync(destFile)) {
          const backupSubdir = path.join(backupDir, rootName, OPENCODE_COMMAND_TARGET.dir);
          fs.mkdirSync(backupSubdir, { recursive: true });
          fs.copyFileSync(destFile, path.join(backupSubdir, fileName));
          pushManifestEntry(manifest.backups, rootName, relFile);
          info(`备份: ${c.d(relFile)}`);
        }

        const content = generateOpenCodeCommandContent(skill, skill.relPath, skill.runtimeType);
        fs.writeFileSync(destFile, content);
        pushManifestEntry(manifest.installed, rootName, relFile);
        totalFiles++;
      });
    });

    ok(`${OPENCODE_COMMAND_TARGET.dir}/ ${c.d(`(自动生成 ${totalFiles} 个 ${OPENCODE_COMMAND_TARGET.label})`)}`);
    return totalFiles;
  }

  function installGeminiContext(targetDir, backupDir, manifest, selectedStyle) {
    const relPath = 'GEMINI.md';
    backupManagedPathIfExists('gemini', 'gemini', backupDir, relPath, manifest);
    const destPath = path.join(targetDir, relPath);
    const content = renderGeminiContext(PKG_ROOT, selectedStyle.slug);
    fs.writeFileSync(destPath, content);
    pushManifestEntry(manifest.installed, 'gemini', relPath);
    ok(`${relPath} ${c.d(`(动态生成: ${selectedStyle.slug})`)}`);
  }

  function normalizeInstallEntry(entry, defaultRoot) {
    if (typeof entry === 'string') return { root: defaultRoot, path: entry };
    if (entry && typeof entry === 'object' && typeof entry.path === 'string') {
      return { root: entry.root || defaultRoot, path: entry.path };
    }
    return null;
  }

  function manifestHasEntry(list, defaultRoot, rootName, relPath) {
    return (list || []).some((entry) => {
      const normalized = normalizeInstallEntry(entry, defaultRoot);
      return normalized && normalized.root === rootName && normalized.path === relPath;
    });
  }

  function readPreviousManifest(backupDir) {
    const manifestFile = path.join(backupDir, 'manifest.json');
    if (!fs.existsSync(manifestFile)) return null;
    try {
      return JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    } catch {
      return null;
    }
  }

  function findPreviousBackup(previousInstall, rootName, relPath) {
    if (!previousInstall) return null;
    if (!manifestHasEntry(previousInstall.manifest.backups, previousInstall.defaultRoot, rootName, relPath)) {
      return null;
    }
    const rooted = path.join(previousInstall.backupDir, rootName, relPath);
    if (fs.existsSync(rooted)) return rooted;
    const legacy = path.join(previousInstall.backupDir, relPath);
    if (fs.existsSync(legacy)) return legacy;
    return null;
  }

  function installCore(tgt, selectedStyle, selectedPersona, packPlan, opts = {}) {
    void opts; // reserved for future inject-plane opts (Agent OS v5)
    const openClawRuntime = tgt === 'openclaw' ? resolveOpenClawRuntime({ HOME, warn }) : null;
    const runtimeRoots = openClawRuntime
      ? {
        openclaw: openClawRuntime.rootDir,
        'openclaw-workspace': openClawRuntime.workspaceDir,
      }
      : null;
    const targetDir = resolveManagedRootDir(tgt, tgt, runtimeRoots);

    // 老路径自动迁移：v3 把 .sage-* 重命名为 .code-abyss-* 以去人格化（θ）
    // 检测旧路径，silently rename — 用户无感知
    migrateLegacyPaths(targetDir, info);

    const backupDir = path.join(targetDir, '.code-abyss-backup');
    const manifestPath = path.join(backupDir, 'manifest.json');
    const previousBackupDir = fs.existsSync(backupDir)
      ? `${backupDir}.previous-${process.pid}-${Date.now()}`
      : null;

    const installSummary = tgt === 'codex'
      ? `${c.cyn(resolveManagedRootDir(tgt, 'codex', runtimeRoots))} + ${c.cyn(resolveManagedRootDir(tgt, 'agents', runtimeRoots))}`
      : tgt === 'openclaw'
        ? `${c.cyn(targetDir)} + ${c.cyn(resolveManagedRootDir(tgt, 'openclaw-workspace', runtimeRoots))}`
        : c.cyn(targetDir);
    step(1, 3, `安装核心文件 → ${installSummary}`);
    let previousManifest = null;
    if (previousBackupDir) {
      rmSafe(previousBackupDir);
      fs.renameSync(backupDir, previousBackupDir);
      previousManifest = readPreviousManifest(previousBackupDir);
    }
    fs.mkdirSync(backupDir, { recursive: true });

    if (tgt === 'codex') {
      cleanupLegacyCodexRuntime({ HOME, info });
    }

    const filesToInstall = tgt === 'codex'
      ? getCodexCoreFiles()
      : tgt === 'gemini'
        ? getGeminiCoreFiles()
        : tgt === 'openclaw'
          ? getOpenClawCoreFiles()
          : tgt === 'opencode'
            ? getOpenCodeCoreFiles()
            : getClaudeCoreFiles();

    const manifest = {
      manifest_version: 2, version: VERSION, target: tgt,
      timestamp: new Date().toISOString(), style: selectedStyle.slug, persona: selectedPersona.slug, installed: [], backups: [],
      runtime_roots: runtimeRoots || undefined,
      project_packs: packPlan.selected,
      optional_policy: packPlan.optionalPolicy || 'auto',
      pack_reports: [],
    };

    const previousInstall = previousManifest
      ? {
        backupDir: previousBackupDir,
        manifest: previousManifest,
        defaultRoot: previousManifest.target || tgt,
      }
      : null;
    const carriedBackups = new Set();
    function backupBeforeReplace(rootName, relPath, targetPath, label) {
      const key = `${rootName}\0${relPath}`;
      if (carriedBackups.has(key)) return false;

      const previousBackup = findPreviousBackup(previousInstall, rootName, relPath);
      if (previousBackup) {
        const backupPath = path.join(backupDir, rootName, relPath);
        rmSafe(backupPath);
        copyRecursive(previousBackup, backupPath);
        pushManifestEntry(manifest.backups, rootName, relPath);
        carriedBackups.add(key);
        info(`保留原备份: ${c.d(label)}`);
        return true;
      }

      const wasManaged = previousInstall
        && manifestHasEntry(previousInstall.manifest.installed, previousInstall.defaultRoot, rootName, relPath);
      if (wasManaged || !fs.existsSync(targetPath)) return false;

      const backupPath = path.join(backupDir, rootName, relPath);
      rmSafe(backupPath);
      copyRecursive(targetPath, backupPath);
      pushManifestEntry(manifest.backups, rootName, relPath);
      carriedBackups.add(key);
      info(`备份: ${c.d(label)}`);
      return true;
    }

    filesToInstall.forEach(({ src, dest, root }) => {
      const rootName = root || tgt;
      const srcPath = path.join(PKG_ROOT, src);
      const destRoot = resolveManagedRootDir(tgt, rootName, runtimeRoots);
      const destPath = path.join(destRoot, dest);
      if (!fs.existsSync(srcPath)) {
        if (src === 'skills') {
          fail(`核心文件缺失: ${srcPath}\n    请尝试: npm cache clean --force && npx code-abyss`);
          process.exit(1);
        }
        warn(`跳过: ${src}`); return;
      }

      let srcStat;
      try { srcStat = fs.statSync(srcPath); } catch (e) {
        warn(`无法读取源: ${srcPath}`); return;
      }

      // 目录类条目（skills/、output-styles/、bin/lib/）展开为 children 逐个安装：
      // 防止用户原有的自定义 skills 在安装期间被整目录冻结到 .code-abyss-backup/。
      // 每个 child 独立备份、独立 manifest 追踪（{path: "skills/domains"} 而非 {path: "skills"}）。
      if (srcStat.isDirectory()) {
        let children;
        try { children = fs.readdirSync(srcPath); } catch (e) {
          warn(`无法读取目录: ${srcPath}`); return;
        }
        const visible = children.filter(child => !shouldSkip(child));
        if (visible.length === 0) {
          warn(`目录为空: ${src}`); return;
        }
        visible.forEach(child => {
          const childSrc = path.join(srcPath, child);
          const childDest = path.join(destPath, child);
          const childRel = path.posix.join(dest, child);
          const childLabel = rootName === tgt ? childRel : `${rootName}/${childRel}`;

          backupBeforeReplace(rootName, childRel, childDest, childLabel);
          ok(childLabel);
          rmSafe(childDest);
          copyRecursive(childSrc, childDest);
          pushManifestEntry(manifest.installed, rootName, childRel);
        });
        return;
      }

      // 文件类条目保持原行为：整体备份 + 替换
      const fileLabel = rootName === tgt ? dest : `${rootName}/${dest}`;
      backupBeforeReplace(rootName, dest, destPath, fileLabel);
      ok(fileLabel);
      rmSafe(destPath);
      copyRecursive(srcPath, destPath);
      pushManifestEntry(manifest.installed, rootName, dest);
    });

    pushPackReport(manifest, {
      pack: 'abyss',
      host: tgt,
      status: 'installed',
      source: 'bundled',
    });

    if (tgt === 'claude') {
      const skillsSrc = path.join(PKG_ROOT, 'skills');
      installGeneratedCommands(skillsSrc, targetDir, backupDir, manifest);
      if (packPlan.selected.includes('gstack')) {
        const sourceMode = (packPlan.sources && packPlan.sources.gstack) || 'pinned';
        const result = installGstackClaudePack({
          HOME, backupDir, manifest, info, ok, warn,
          sourceMode, projectRoot: packPlan.root, fallback: true,
        });
        pushPackReport(manifest, {
          pack: 'gstack', host: 'claude',
          status: result.installed ? 'installed' : 'skipped',
          source: resolveEffectivePackSource(sourceMode, result),
          reason: result.reason || null,
        });
      } else if (packPlan.required.includes('gstack') || packPlan.optional.includes('gstack')) {
        const sourceMode = (packPlan.sources && packPlan.sources.gstack) || 'pinned';
        pushPackReport(manifest, {
          pack: 'gstack', host: 'claude',
          status: sourceMode === 'disabled' ? 'disabled' : 'skipped',
          source: sourceMode,
          reason: sourceMode === 'disabled' ? 'source-disabled' : `optional-policy-${packPlan.optionalPolicy || 'auto'}`,
        });
      }
    } else if (tgt === 'opencode') {
      const skillsSrc = path.join(PKG_ROOT, 'skills');
      installGeneratedOpenCodeCommands(skillsSrc, targetDir, backupDir, manifest);
      // gstack 尚无 opencode host 支持：声明了也如实报 skipped，不假装装过
      if (packPlan.selected.includes('gstack') || packPlan.required.includes('gstack') || packPlan.optional.includes('gstack')) {
        pushPackReport(manifest, {
          pack: 'gstack', host: 'opencode',
          status: 'skipped',
          source: (packPlan.sources && packPlan.sources.gstack) || 'pinned',
          reason: 'no-opencode-host-support',
        });
      }
    } else if (tgt === 'codex') {
      if (packPlan.selected.includes('gstack')) {
        const sourceMode = (packPlan.sources && packPlan.sources.gstack) || 'pinned';
        const result = installGstackCodexPack({
          HOME, backupDir, manifest, info, ok, warn,
          sourceMode, projectRoot: packPlan.root, fallback: true,
        });
        pushPackReport(manifest, {
          pack: 'gstack', host: 'codex',
          status: result.installed ? 'installed' : 'skipped',
          source: resolveEffectivePackSource(sourceMode, result),
          reason: result.reason || null,
        });
      } else if (packPlan.required.includes('gstack') || packPlan.optional.includes('gstack')) {
        const sourceMode = (packPlan.sources && packPlan.sources.gstack) || 'pinned';
        pushPackReport(manifest, {
          pack: 'gstack', host: 'codex',
          status: sourceMode === 'disabled' ? 'disabled' : 'skipped',
          source: sourceMode,
          reason: sourceMode === 'disabled' ? 'source-disabled' : `optional-policy-${packPlan.optionalPolicy || 'auto'}`,
        });
      }
    } else if (tgt === 'gemini') {
      const skillsSrc = path.join(PKG_ROOT, 'skills');
      installGeneratedGeminiCommands(skillsSrc, targetDir, backupDir, manifest);
      installGeminiContext(targetDir, backupDir, manifest, selectedStyle);
      if (packPlan.selected.includes('gstack')) {
        const sourceMode = (packPlan.sources && packPlan.sources.gstack) || 'pinned';
        const result = installGstackGeminiPack({
          HOME, backupDir, manifest, info, ok, warn,
          sourceMode, projectRoot: packPlan.root, fallback: true,
        });
        pushPackReport(manifest, {
          pack: 'gstack', host: 'gemini',
          status: result.installed ? 'installed' : 'skipped',
          source: resolveEffectivePackSource(sourceMode, result),
          reason: result.reason || null,
        });
      } else if (packPlan.required.includes('gstack') || packPlan.optional.includes('gstack')) {
        const sourceMode = (packPlan.sources && packPlan.sources.gstack) || 'pinned';
        pushPackReport(manifest, {
          pack: 'gstack', host: 'gemini',
          status: sourceMode === 'disabled' ? 'disabled' : 'skipped',
          source: sourceMode,
          reason: sourceMode === 'disabled' ? 'source-disabled' : `optional-policy-${packPlan.optionalPolicy || 'auto'}`,
        });
      }
    } else if (tgt === 'openclaw') {
      const workspaceDir = resolveManagedRootDir(tgt, 'openclaw-workspace', runtimeRoots);
      fs.mkdirSync(workspaceDir, { recursive: true });

      backupManagedPathIfExists(tgt, 'openclaw-workspace', backupDir, 'AGENTS.md', manifest, runtimeRoots);
      backupManagedPathIfExists(tgt, 'openclaw-workspace', backupDir, 'SOUL.md', manifest, runtimeRoots);

      const agentsMdPath = path.join(workspaceDir, 'AGENTS.md');
      const soulMdPath = path.join(workspaceDir, 'SOUL.md');
      const unifiedContent = renderGeminiContext(PKG_ROOT, selectedStyle.slug, selectedPersona.slug);

      fs.writeFileSync(agentsMdPath, unifiedContent);
      fs.writeFileSync(soulMdPath, unifiedContent);
      pushManifestEntry(manifest.installed, 'openclaw-workspace', 'AGENTS.md');
      pushManifestEntry(manifest.installed, 'openclaw-workspace', 'SOUL.md');

      ok(`AGENTS.md ${c.d(`(动态生成: ${selectedPersona.slug} + ${selectedStyle.slug})`)}`);
      ok(`SOUL.md ${c.d(`(动态生成: ${selectedPersona.slug} + ${selectedStyle.slug})`)}`);

      // gstack 可选 pack（与 claude/codex/gemini 三家保持一致的调度语义）
      if (packPlan.selected.includes('gstack')) {
        const sourceMode = (packPlan.sources && packPlan.sources.gstack) || 'pinned';
        const result = installGstackPack('openclaw', {
          HOME, backupDir, manifest, info, ok, warn,
          sourceMode, projectRoot: packPlan.root, fallback: true,
        });
        pushPackReport(manifest, {
          pack: 'gstack', host: 'openclaw',
          status: result.installed ? 'installed' : 'skipped',
          source: resolveEffectivePackSource(sourceMode, result),
          reason: result.reason || null,
        });
      } else if (packPlan.required.includes('gstack') || packPlan.optional.includes('gstack')) {
        const sourceMode = (packPlan.sources && packPlan.sources.gstack) || 'pinned';
        pushPackReport(manifest, {
          pack: 'gstack', host: 'openclaw',
          status: sourceMode === 'disabled' ? 'disabled' : 'skipped',
          source: sourceMode,
          reason: sourceMode === 'disabled' ? 'source-disabled' : `optional-policy-${packPlan.optionalPolicy || 'auto'}`,
        });
      }
    }

    let settingsPath = null;
    let settings = {};
    if (tgt === 'claude') {
      settingsPath = path.join(targetDir, 'settings.json');
      if (fs.existsSync(settingsPath)) {
        try {
          settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        } catch (e) {
          warn('settings.json 解析失败，将使用空配置');
          settings = {};
        }
        fs.mkdirSync(path.join(backupDir, 'claude'), { recursive: true });
        fs.copyFileSync(settingsPath, path.join(backupDir, 'claude', 'settings.json'));
        pushManifestEntry(manifest.backups, 'claude', 'settings.json');
      }
      settings.outputStyle = selectedStyle.slug;
      ok(`outputStyle = ${c.mag(selectedStyle.slug)}`);
      // Graph hooks: production path is `abyss attach claude`. Reinstall strips
      // legacy code-abyss marker entries so stale bash paths do not 127.
      if (stripAbyssHooks(settings)) {
        info('abyss hooks → 已剥除旧 code-abyss 条目（请用 abyss attach claude）');
      }
      fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
      pushManifestEntry(manifest.installed, 'claude', 'settings.json');
      // V5.4 inject plane: thin judgment map artifact (not full kernel bodies)
      stripInjectArtifact(targetDir);
      writeInjectArtifact(targetDir, { targetName: 'claude', info });
      pushManifestEntry(manifest.installed, 'claude', INJECT_REL_PATH);
    } else if (tgt === 'gemini') {
      settingsPath = path.join(targetDir, 'settings.json');
      if (fs.existsSync(settingsPath)) {
        try {
          settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        } catch (e) {
          warn('Gemini settings.json 解析失败，将使用空配置');
          settings = {};
        }
        fs.mkdirSync(path.join(backupDir, 'gemini'), { recursive: true });
        fs.copyFileSync(settingsPath, path.join(backupDir, 'gemini', 'settings.json'));
        pushManifestEntry(manifest.backups, 'gemini', 'settings.json');
      }
      if (stripAbyssHooks(settings)) {
        info('abyss hooks → 已剥除旧 code-abyss 条目（请用 abyss attach gemini）');
      }
      fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
      pushManifestEntry(manifest.installed, 'gemini', 'settings.json');
    } else if (tgt === 'codex') {
      pruneLegacyCodexSettings(tgt, backupDir, manifest);
      // V5.4 inject plane for codex (same thin artifact as claude)
      stripInjectArtifact(targetDir);
      writeInjectArtifact(targetDir, { targetName: 'codex', info });
      pushManifestEntry(manifest.installed, 'codex', INJECT_REL_PATH);
    } else if (tgt === 'opencode') {
      // OpenCode config: surgical default_agent write only — no template merge,
      // opencode.json 不进 manifest.installed/backups（用户 provider/apiKey 等编辑
      // 在卸载时经 manifest.default_agent 外科还原，文件本身永不被删/被旧备份覆盖）。
      if (selectedPersona) {
        const result = setOpenCodeDefaultAgent({ targetDir, personaSlug: selectedPersona.slug });
        manifest.default_agent = result;
        ok(`default_agent = ${c.mag(selectedPersona.slug)}`);
      }
    } else {
      pruneLegacyCodexSettings(tgt, backupDir, manifest);
    }

    if (selectedPersona) {
      if (tgt === 'claude') {
        const claudeMdPath = path.join(targetDir, 'CLAUDE.md');
        const guidance = renderGeminiContext(PKG_ROOT, selectedStyle.slug, selectedPersona.slug);
        backupBeforeReplace('claude', 'CLAUDE.md', claudeMdPath, 'CLAUDE.md');
        fs.writeFileSync(claudeMdPath, guidance);
        pushManifestEntry(manifest.installed, 'claude', 'CLAUDE.md');
        ok(`人格（心）→ ${c.mag(selectedPersona.label)} (${selectedPersona.slug})`);
        ok(`风格（口）→ ${c.mag(selectedStyle.label)} → ~/.claude/CLAUDE.md`);
      } else if (tgt === 'gemini') {
        const geminiMdPath = path.join(targetDir, 'GEMINI.md');
        const guidance = renderGeminiContext(PKG_ROOT, selectedStyle.slug, selectedPersona.slug);
        fs.writeFileSync(geminiMdPath, guidance);
        ok(`人格（心）→ ${c.mag(selectedPersona.label)} (${selectedPersona.slug})`);
      } else if (tgt === 'codex') {
        const instructionMdPath = path.join(targetDir, 'instruction.md');
        const guidance = renderCodexAgents(PKG_ROOT, selectedStyle.slug, selectedPersona.slug);
        backupBeforeReplace('codex', 'instruction.md', instructionMdPath, 'instruction.md');
        fs.writeFileSync(instructionMdPath, guidance);
        pushManifestEntry(manifest.installed, 'codex', 'instruction.md');
        ok(`人格（心）→ ${c.mag(selectedPersona.label)} (${selectedPersona.slug})`);
        ok(`风格（口）→ ${c.mag(selectedStyle.label)} → ~/.codex/instruction.md`);
      } else if (tgt === 'opencode') {
        const agentDir = path.join(targetDir, 'agent');
        fs.mkdirSync(agentDir, { recursive: true });
        const agentRel = `agent/${selectedPersona.slug}.md`;
        const agentPath = path.join(targetDir, agentRel);
        backupBeforeReplace('opencode', agentRel, agentPath, agentRel);
        const guidance = renderOpenCodeAgents(PKG_ROOT, selectedStyle.slug, selectedPersona.slug);
        fs.writeFileSync(agentPath, buildOpenCodeAgentFile(selectedPersona, selectedStyle, guidance));
        pushManifestEntry(manifest.installed, 'opencode', agentRel);
        ok(`人格（心）→ ${c.mag(selectedPersona.label)} (${selectedPersona.slug})`);
        ok(`风格（口）→ ${c.mag(selectedStyle.label)} → agent/${selectedPersona.slug}.md`);
      }
    }

    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

    const uSrc = path.join(PKG_ROOT, 'bin', 'uninstall.js');
    const uDest = path.join(targetDir, '.code-abyss-uninstall.js');
    if (fs.existsSync(uSrc)) { fs.copyFileSync(uSrc, uDest); fs.chmodSync(uDest, '755'); }
    return {
      targetDir,
      settingsPath,
      settings,
      manifest,
      manifestPath,
      packPlan,
      backupDir,
      backupManagedPath: backupBeforeReplace,
      cleanupPreviousBackup: () => {
        if (previousBackupDir) rmSafe(previousBackupDir);
      },
    };
  }

  return {
    installCore,
    installGeneratedArtifacts,
    installGeneratedCommands,
    installGeneratedGeminiCommands,
    installGeneratedOpenCodeCommands,
    installGeminiContext,
  };
}

module.exports = { createInstallCore };
