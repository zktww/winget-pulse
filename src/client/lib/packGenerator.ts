export {
  generatePackScript,
  parseWingetImportText,
  type PackActionMode,
  type PackExportFormat
} from '../../shared/packParser';

export function triggerTextDownload(filename: string, content: string): void {
  const blob = new Blob([filename.endsWith('.ps1') ? '\uFEFF' + content : content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
