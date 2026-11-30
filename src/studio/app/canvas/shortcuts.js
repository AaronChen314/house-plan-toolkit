// 键位表与分发。单键切工具，编辑类走 Ctrl/⌘。
// 在输入框里一律不拦截（画布上的数值输入是独立输入框）。

export const TOOLS = [
  {id: 'select', name: '选择', key: 'V', hint: '点选 / 框选；拖动平移用空格或中键'},
  {id: 'wall', name: '画墙', key: 'W', hint: '点起点 → 点终点；连续画，Enter 结束'},
  {id: 'rect', name: '柱', key: 'R', hint: '拖出矩形截面'},
  {id: 'polygon', name: '多边形', key: 'P', hint: '逐点 + 双击闭合'},
  {id: 'door', name: '门', key: 'D', hint: '在墙上按下并拖出门洞宽度'},
  {id: 'window', name: '窗', key: 'C', hint: '在墙上按下并拖出窗口宽度'},
  {id: 'mark', name: '标记', key: 'N', hint: '拖一个范围，写一句"这里是什么"'},
  {id: 'invalid', name: '判无效', key: 'X', hint: '点选识别结果，标记为不存在 / 错误'}
];

const KEY_TO_TOOL = Object.fromEntries(TOOLS.filter(t => t.key).map(t => [t.key.toLowerCase(), t.id]));

export function toolForKey(key) {
  return KEY_TO_TOOL[String(key || '').toLowerCase()] || null;
}

export function isTypingTarget(target) {
  const tag = target?.tagName?.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;
}

export function toolHint(tool) {
  return TOOLS.find(t => t.id === tool)?.hint || '';
}
