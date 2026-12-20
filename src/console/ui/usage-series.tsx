/** Only formatted, authorized ledger facts cross this presentation boundary. */
export interface UsageSeriesControl {
  readonly id: string;
  readonly plan: string;
  readonly capability?: string;
  readonly title: string;
  readonly costHelp?: string;
  readonly metrics: readonly {readonly label: string; readonly value: string}[];
  readonly columns: readonly string[];
  readonly rows: readonly {readonly day: string; readonly current: boolean; readonly count: number; readonly failure: number; readonly tokens?: number | null; readonly values: readonly string[]}[];
}
