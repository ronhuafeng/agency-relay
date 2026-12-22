/** A summary fact; `coverage` counts the opportunities that recorded it. */
export interface UsageSeriesMetric {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly coverage?: {readonly recorded: number; readonly total: number};
}
/** Stable hooks for a measured fact, independent of its formatted copy. */
export function coverageData(coverage: {readonly recorded: number; readonly total: number} | undefined) {
  return coverage ? {"data-recorded": coverage.recorded, "data-opportunities": coverage.total} : {};
}
/** Only formatted, authorized ledger facts cross this presentation boundary. */
export interface UsageSeriesControl {
  readonly id: string;
  readonly plan: string;
  readonly capability?: string;
  readonly title: string;
  readonly costHelp?: string;
  readonly metrics: readonly UsageSeriesMetric[];
  readonly columns: readonly string[];
  readonly rows: readonly {readonly day: string; readonly current: boolean; readonly count: number; readonly failure: number; readonly tokens?: number | null; readonly values: readonly string[]}[];
}
