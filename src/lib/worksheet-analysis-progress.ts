/** 计时和「比平时久」的提醒显示在正文提示文字后面。 */
export const ANALYSIS_STUCK_AFTER_SECONDS = 200;

/** 跟在「正在……，请稍等…」后面的已耗时，和完成后的耗时口径一致。 */
export function worksheetAnalysisElapsedLabel(elapsedSeconds: number): string {
  const seconds = Math.max(0, Math.floor(elapsedSeconds));
  if (seconds < 60) return `耗时 ${seconds} 秒`;
  return `耗时 ${Math.floor(seconds / 60)} 分${seconds % 60 ? ` ${seconds % 60} 秒` : ''}`;
}

/** 超过预期后仍跟在提示文字后面，提醒教师可以继续等，也可以先关掉面板。 */
export function worksheetAnalysisSlowNotice(elapsedSeconds: number): string | null {
  const seconds = Math.max(0, Math.floor(elapsedSeconds));
  if (seconds < ANALYSIS_STUCK_AFTER_SECONDS) return null;
  /* ⚠️ 这里**不说死一个分钟数**：服务端那条上限以后可能会调（教师问过「有些任务很难估时间」），
     写死数字就会变成一句会过期的假话。 */
  return '比平时久，可能平台或网络卡住了 —— 可以继续等，也可以先关掉（它会接着跑，完成时会提示）';
}
