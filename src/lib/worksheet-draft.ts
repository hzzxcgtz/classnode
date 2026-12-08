/**
 * 学习单草稿在 localStorage 里的键。
 *
 * 单独放在 `src/lib` 而不是编辑器核心里：学习单列表页的「新建学习单」要**先清掉
 * 上一次新建留下的草稿**再跳转（点「新建」必须是全空白），而那个页面不该为了一个
 * 键把整份编辑器内核拉进首包。
 *
 * ⚠️ 键里的 `new` 是「还没有服务端 id 的新建草稿」的固定槽位，只能有一份。
 */
export function draftKeyFor(worksheetId: string | null): string {
  return `worksheet-draft:${worksheetId ?? 'new'}`;
}

/**
 * 点「新建学习单」时丢弃上一次新建留下的草稿。
 *
 * 为什么只丢 `new` 槽位：已有学习单的草稿按 id 分键，是「刷新/崩溃后恢复」的保护，
 * 不能碰；只有「还没保存过的新建内容」会在下一次点「新建」时被误恢复成空白页的初始值。
 */
export function discardNewWorksheetDraft(storage: Pick<Storage, 'removeItem'>): void {
  try {
    storage.removeItem(draftKeyFor(null));
  } catch {
    // 隐私模式 / 站点数据被禁：删不掉也不影响 —— 读草稿同样会失败，编辑器仍是空白。
  }
}
