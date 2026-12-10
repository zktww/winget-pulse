export type PresetPackGroup = 'starter' | 'dev' | 'creator' | 'power';

export interface PresetPack {
  key: string;
  group: PresetPackGroup;
  featured?: boolean;
  emoji: string;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  usesLabelZh: string;
  usesLabelEn: string;
  summary: string;
  ids: string[];
}

export const PRESET_PACKS: PresetPack[] = [
  {
    key: 'fresh-pc',
    group: 'starter',
    featured: true,
    emoji: '🚀',
    titleZh: '新电脑必装基石',
    titleEn: 'Fresh Windows Essentials',
    descZh: '重装系统与新机开荒首选：浏览器、解压、秒搜、播放器、密码管理与局域网互传一次配齐。',
    descEn: 'Day-one essentials for any fresh Windows PC: browser, archiver, instant file search, media, vault & LAN transfer.',
    usesLabelZh: '8 款装机常备',
    usesLabelEn: '8 daily essentials',
    summary: 'Chrome · 7-Zip · Everything · PowerToys · VLC · Obsidian · Bitwarden · LocalSend',
    ids: [
      'Google.Chrome',
      '7zip.7zip',
      'voidtools.Everything',
      'Microsoft.PowerToys',
      'VideoLAN.VLC',
      'Obsidian.Obsidian',
      'Bitwarden.Bitwarden',
      'LocalSend.LocalSend'
    ]
  },
  {
    key: 'fullstack-dev',
    group: 'dev',
    featured: true,
    emoji: '🧑‍💻',
    titleZh: '全栈开发工作站',
    titleEn: 'Full-Stack Dev Workstation',
    descZh: '前后端与云原生主力开发环境：编辑器、版本控制、容器、接口调试与数据库客户端。',
    descEn: 'Core full-stack & cloud-native dev toolchain: IDE, Git, Node LTS, Docker, API & DB clients.',
    usesLabelZh: '9 款核心工具',
    usesLabelEn: '9 core dev tools',
    summary: 'VS Code · Git · Terminal · Node.js LTS · Docker · Postman · DBeaver · GitHub CLI · PowerToys',
    ids: [
      'Microsoft.VisualStudioCode',
      'Git.Git',
      'Microsoft.WindowsTerminal',
      'OpenJS.NodeJS.LTS',
      'Docker.DockerDesktop',
      'Postman.Postman',
      'DBeaver.DBeaver.Community',
      'GitHub.cli',
      'Microsoft.PowerToys'
    ]
  },
  {
    key: 'ai-local',
    group: 'dev',
    featured: true,
    emoji: '🤖',
    titleZh: 'AI 与本地大模型套件',
    titleEn: 'Local AI & Python Stack',
    descZh: '在本地跑通开源大模型与 AI Agent 开发：Ollama、LM Studio、Cherry Studio 与现代 Python 工具链。',
    descEn: 'Run local LLMs & AI agents on Windows: Ollama, LM Studio, Cherry Studio, uv & Python 3.12.',
    usesLabelZh: '7 款 AI 利器',
    usesLabelEn: '7 AI & LLM tools',
    summary: 'Ollama · LM Studio · Cherry Studio · Python 3.12 · uv · VS Code · Git',
    ids: [
      'Ollama.Ollama',
      'ElementLabs.LMStudio',
      'kangfenmao.CherryStudio',
      'Python.Python.3.12',
      'astral-sh.uv',
      'Microsoft.VisualStudioCode',
      'Git.Git'
    ]
  },
  {
    key: 'gamer',
    group: 'creator',
    featured: true,
    emoji: '🎮',
    titleZh: '游戏玩家装机清单',
    titleEn: 'PC Gamer Loadout',
    descZh: '主流游戏平台、开黑语音、串流录屏、统一游戏库启动器与显卡帧率监控一步到位。',
    descEn: 'Top game launchers, voice chat, streaming capture, unified library & GPU overlay.',
    usesLabelZh: '7 款玩家必备',
    usesLabelEn: '7 gaming apps',
    summary: 'Steam · Epic Games · GOG Galaxy · Discord · OBS Studio · Playnite · MSI Afterburner',
    ids: [
      'Valve.Steam',
      'EpicGames.EpicGamesLauncher',
      'GOG.Galaxy',
      'Discord.Discord',
      'OBSProject.OBSStudio',
      'Playnite.Playnite',
      'Guru3D.Afterburner'
    ]
  },
  {
    key: 'design',
    group: 'creator',
    emoji: '🎬',
    titleZh: '设计与影音创作',
    titleEn: 'Design & Video Creator',
    descZh: 'UI 交互设计、3D 建模、数字绘画、矢量图形、视频压制转码与高阶截图录屏套装。',
    descEn: 'UI design, 3D modeling, digital painting, vector illustration, video transcoding & screen capture.',
    usesLabelZh: '7 款创作利器',
    usesLabelEn: '7 creative apps',
    summary: 'Figma · Blender · OBS Studio · Krita · Inkscape · HandBrake · ShareX',
    ids: [
      'Figma.Figma',
      'BlenderFoundation.Blender',
      'OBSProject.OBSStudio',
      'KDE.Krita',
      'Inkscape.Inkscape',
      'HandBrake.HandBrake',
      'ShareX.ShareX'
    ]
  },
  {
    key: 'opensource',
    group: 'starter',
    emoji: '🌿',
    titleZh: '高口碑纯开源平替',
    titleEn: 'Open-Source Alternatives',
    descZh: '零广告、零捆绑、隐私优先的开源桌面精品：办公套件、隐私浏览器、PDF 阅读与跨端传输。',
    descEn: 'Zero-ad, privacy-first open-source desktop software replacing bloated commercial tools.',
    usesLabelZh: '8 款开源精品',
    usesLabelEn: '8 FOSS apps',
    summary: 'LibreOffice · Zen Browser · VLC · 7-Zip · Bitwarden · ShareX · LocalSend · SumatraPDF',
    ids: [
      'TheDocumentFoundation.LibreOffice',
      'Zen-Team.Zen-Browser',
      'VideoLAN.VLC',
      '7zip.7zip',
      'Bitwarden.Bitwarden',
      'ShareX.ShareX',
      'LocalSend.LocalSend',
      'SumatraPDF.SumatraPDF'
    ]
  },
  {
    key: 'office-research',
    group: 'starter',
    emoji: '📚',
    titleZh: '高效办公与学术研究',
    titleEn: 'Office & Academic Research',
    descZh: '知识库双链笔记、文献管理、极速 PDF 与电子书阅读、划词翻译及贴图截屏组合。',
    descEn: 'PKM notes, reference management, fast PDF/ebook readers, instant translation & pinned screenshots.',
    usesLabelZh: '8 款效率工具',
    usesLabelEn: '8 productivity apps',
    summary: 'Obsidian · Notion · Zotero · SumatraPDF · pot 划词翻译 · Snipaste · Calibre · Everything',
    ids: [
      'Obsidian.Obsidian',
      'Notion.Notion',
      'DigitalScholar.Zotero',
      'SumatraPDF.SumatraPDF',
      'Pylogmon.pot',
      'liule.Snipaste',
      'calibre.calibre',
      'voidtools.Everything'
    ]
  },
  {
    key: 'terminal-cli',
    group: 'power',
    emoji: '⌨️',
    titleZh: '现代终端效率利器',
    titleEn: 'Modern CLI Power Tools',
    descZh: '告别老旧命令行：PowerShell 7 + Starship 美化 + Rust 极速搜索/JSON 处理/Git TUI 全家桶。',
    descEn: 'Supercharge Windows Terminal with PowerShell 7, Starship prompt, ripgrep, fd, fzf, jq & lazygit.',
    usesLabelZh: '9 款命令行神器',
    usesLabelEn: '9 CLI power tools',
    summary: 'Terminal · PowerShell 7 · Starship · ripgrep · fd · fzf · jq · lazygit · fastfetch',
    ids: [
      'Microsoft.WindowsTerminal',
      'Microsoft.PowerShell',
      'Starship.Starship',
      'BurntSushi.ripgrep.MSVC',
      'sharkdp.fd',
      'junegunn.fzf',
      'jqlang.jq',
      'JesseDuffield.lazygit',
      'Fastfetch-cli.Fastfetch'
    ]
  },
  {
    key: 'devops-net',
    group: 'power',
    emoji: '🛠️',
    titleZh: '运维与网络排查箱',
    titleEn: 'DevOps & SysAdmin Kit',
    descZh: '抓包分析、SSH/SFTP 终端、异地组网、Kubernetes 集群管理与微软官方系统级进程诊断套件。',
    descEn: 'Packet analysis, SSH/SFTP terminals, mesh VPN, Kubernetes CLI & Microsoft Sysinternals suite.',
    usesLabelZh: '8 款运维重器',
    usesLabelEn: '8 SysAdmin tools',
    summary: 'Wireshark · WinSCP · Tabby · PuTTY · Tailscale · Docker · kubectl · Sysinternals',
    ids: [
      'WiresharkFoundation.Wireshark',
      'WinSCP.WinSCP',
      'Eugeny.Tabby',
      'PuTTY.PuTTY',
      'Tailscale.Tailscale',
      'Docker.DockerDesktop',
      'Kubernetes.kubectl',
      'Microsoft.Sysinternals.Suite'
    ]
  }
];

export function findPresetPackByKey(rawKey: string | null | undefined): PresetPack | null {
  if (!rawKey) return null;
  const clean = rawKey.trim().toLowerCase();
  if (!clean) return null;
  // Backward-compatible alias for legacy 'dev' preset key
  const normalized = clean === 'dev' ? 'fullstack-dev' : clean;
  return PRESET_PACKS.find((p) => p.key === normalized) ?? null;
}
