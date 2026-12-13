export interface ReviewCount {label:string;value:string}

export function ReviewCounts({counts}:{readonly counts:readonly ReviewCount[]}) {
  return <dl className="feishu-review-counts" aria-label="工具变更摘要">{counts.map(({label,value})=>
    <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
  )}</dl>;
}
