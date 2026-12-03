/** Compare the complete proposed selection, including tools outside the visible result page. */
export function feishuToolChanges(
  tools: readonly {name:string;highRisk?:boolean}[],
  current: ReadonlySet<string>,
  selected: ReadonlySet<string>
) {
  const highRisk=tools.filter(tool=>tool.highRisk&&selected.has(tool.name));
  return {
    selected:selected.size,
    highRisk:highRisk.length,
    added:[...selected].filter(name=>!current.has(name)).length,
    removed:[...current].filter(name=>!selected.has(name)).length,
    addedHighRisk:highRisk.filter(tool=>!current.has(tool.name)).map(tool=>tool.name),
  };
}
