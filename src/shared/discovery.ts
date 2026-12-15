// Editorial choices, not popularity rankings. Each app is also in the preview
// pack. Deep links open the existing preview without writing to the local pack.
export const picks = [
  {
    key: 'fresh-pc', zh: '新机常备', en: 'Essentials',
    guide: ['seven-zip', '如何选择解压工具', 'Choosing a 7-Zip package'],
    apps: [
      ['7zip.7zip', '7-Zip', '压缩与解压', 'Archives'],
      ['voidtools.Everything', 'Everything', '文件速查', 'Find files'],
      ['Microsoft.PowerToys', 'PowerToys', '桌面工具', 'Desktop tools']
    ]
  },
  {
    key: 'fullstack-dev', zh: '开发工具', en: 'Development',
    guide: ['git-for-windows', '日常开发要装哪个 Git', 'Choosing Git for Windows'],
    apps: [
      ['Microsoft.VisualStudioCode', 'VS Code', '编辑代码', 'Code editor'],
      ['Git.Git', 'Git', '版本管理', 'Version control'],
      ['OpenJS.NodeJS.LTS', 'Node.js LTS', '运行环境', 'JS runtime']
    ]
  },
  {
    key: 'ai-local', zh: '本地 AI', en: 'Local AI',
    guide: ['python-minor', '如何选择 Python 版本', 'Choosing a Python version'],
    apps: [
      ['Ollama.Ollama', 'Ollama', '本地模型', 'Local models'],
      ['ElementLabs.LMStudio', 'LM Studio', '桌面对话', 'Desktop chat'],
      ['Python.Python.3.12', 'Python 3.12', '脚本工具', 'Scripting']
    ]
  },
  {
    key: 'design', zh: '影音创作', en: 'Creative',
    guide: ['screen-capture', '如何选择录屏和截图工具', 'Screen recording and screenshots'],
    apps: [
      ['OBSProject.OBSStudio', 'OBS Studio', '录屏直播', 'Recording'],
      ['ShareX.ShareX', 'ShareX', '截图标注', 'Screenshots'],
      ['KDE.Krita', 'Krita', '数字绘画', 'Painting']
    ]
  }
] as const;

export function isShelfPreset(key: string) {
  return picks.some(p => p.key === key);
}

export function suggestTopic(id: string) {
  if (/chatgpt|openai|ollama|lmstudio|deepseek|claude|(?:^|[.-])(?:ai|llm)(?:$|[.-])/i.test(id)) return 'ai-local';
  if (/video|audio|capture|photo|image|ffmpeg/i.test(id)) return 'design';
  if (/editor|terminal|python|nodejs|docker|git(?:hub|lab)|vscode|visualstudio/i.test(id)) return 'fullstack-dev';
  return 'fresh-pc';
}
