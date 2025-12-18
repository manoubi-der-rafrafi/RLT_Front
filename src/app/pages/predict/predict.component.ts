import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { TrainerService } from '../rlt-trainer/trainer.service';
import { Subscription } from 'rxjs';

interface FeatureField {
  name: string;
  type?: string;
  options?: string[];
}

@Component({
  selector: 'app-predict',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './predict.component.html',
  styleUrl: './predict.component.css'
})
export class PredictComponent implements OnInit, OnDestroy {
  modelName = '';
  features: FeatureField[] = [];
  featureValues: Record<string, string> = {};
  loading = false;
  error = '';
  private routeSub?: Subscription;
  predictLoading = false;
  predictError = '';
  predictResult: string | number | null = null;
  rawPredictResult: number | null = null;
  jobEval?: { rmse?: number; mae?: number; r2?: number };
  jobGridResults?: { params?: Record<string, unknown>; mean_score_neg_mse?: number; rmse?: number }[];
  jobGridBest?: Record<string, { params?: Record<string, unknown>; mean_score_neg_mse?: number; rmse?: number }>;
  jobTraining?: { best_params?: Record<string, unknown> };
  jobCurrentGrid?: { idx?: number; total?: number; result?: { params?: Record<string, unknown>; mean_score_neg_mse?: number; rmse?: number } };

  constructor(private route: ActivatedRoute, private trainerService: TrainerService) {}

  ngOnInit(): void {
    this.routeSub = this.route.paramMap.subscribe((params) => {
      this.modelName = params.get('model') ?? '';
      if (!this.modelName) {
        this.resetState();
        return;
      }
      this.fetchFeatures(this.modelName);
      this.loadJobSummary(this.modelName);
    });
  }

  ngOnDestroy(): void {
    this.routeSub?.unsubscribe();
  }

  private fetchFeatures(model: string): void {
    this.loading = true;
    this.error = '';
    this.predictError = '';
    this.predictResult = null;
    this.rawPredictResult = null;
    this.features = [];
    this.featureValues = {};

    this.trainerService.getModelFeatures(model).subscribe({
      next: (res) => {
        const specs = res.schema?.features ?? [];
        const namesFromSchema = res.schema?.feature_names ?? [];
        const orderedNames =
          namesFromSchema.length > 0
            ? namesFromSchema
            : specs
                .map((f) => f?.name)
                .filter((n): n is string => typeof n === 'string' && n.length > 0);

        const specMap = specs.reduce<Record<string, { name: string; type?: string; mapping?: Record<string, number> }>>(
          (acc, spec) => {
            if (spec?.name) acc[spec.name] = spec;
            return acc;
          },
          {}
        );

        this.features = orderedNames.map((name) => {
          const spec = specMap[name];
          const options = spec?.mapping ? Object.keys(spec.mapping) : undefined;
          return { name, type: spec?.type, options };
        });

        if (!this.features.length && specs.length) {
          this.features = specs
            .filter((s): s is { name: string; type?: string; mapping?: Record<string, number> } => !!s?.name)
            .map((spec) => ({
              name: spec.name,
              type: spec.type,
              options: spec.mapping ? Object.keys(spec.mapping) : undefined
            }));
        }

        this.featureValues = this.features.reduce<Record<string, string>>((acc, f) => {
          acc[f.name] = '';
          return acc;
        }, {});
        this.loading = false;
      },
      error: (err) => {
        const detail = (err?.error as { detail?: string })?.detail;
        this.error = detail ?? 'Impossible de recuperer les features du modele.';
        this.loading = false;
      }
    });
  }

  private resetState(): void {
    this.features = [];
    this.featureValues = {};
    this.loading = false;
    this.error = '';
    this.predictError = '';
    this.predictResult = null;
    this.jobEval = undefined;
    this.jobGridResults = undefined;
    this.jobGridBest = undefined;
    this.jobTraining = undefined;
    this.jobCurrentGrid = undefined;
  }

  onSubmitPredict(): void {
    if (!this.modelName || !this.features.length) {
      return;
    }

    this.predictLoading = true;
    this.predictError = '';
    this.predictResult = null;

    const payload = {
      model_name: this.modelName,
      features: { ...this.featureValues }
    };

    this.trainerService.predict(payload).subscribe({
      next: (res) => {
        this.predictResult = res.mapped_prediction ?? res.raw_prediction ?? null;
        this.rawPredictResult = res.raw_prediction ?? null;
        this.predictLoading = false;
      },
      error: (err) => {
        const detail = (err?.error as { detail?: string })?.detail;
        this.predictError = detail ?? 'Erreur lors de la prediction.';
        this.predictLoading = false;
      }
    });
  }

  private loadJobSummary(target: string): void {
    this.trainerService.getJobByTarget(target).subscribe({
      next: (res) => {
        const payload = (res as { job?: any })?.job ?? null;
        const job = (payload as any)?.job ?? payload; // support shape {job_id, job:{...}} or flat
        if (!job || typeof job !== 'object') {
          return;
        }
        this.jobEval = job.evaluation ?? undefined;
        this.jobGridResults = Array.isArray(job.grid_results) ? job.grid_results : undefined;
        this.jobGridBest = job.grid_best_by_model ?? undefined;
        this.jobTraining = job.training ?? undefined;
        this.jobCurrentGrid = job.current_grid ?? undefined;
      },
      error: () => {
        this.jobEval = undefined;
        this.jobGridResults = undefined;
        this.jobGridBest = undefined;
        this.jobTraining = undefined;
        this.jobCurrentGrid = undefined;
      }
    });
  }

  // -------- Derived (charts) ----------
  get evalMetrics(): { rmse?: number; mae?: number; r2?: number } {
    return this.jobEval ?? {};
  }

  get barChartData(): { label: string; value?: number; width: number; display: string; isPositive: boolean }[] {
    const { rmse, mae, r2 } = this.evalMetrics;
    const entries: { label: string; value?: number }[] = [
      { label: 'RMSE', value: rmse },
      { label: 'MAE', value: mae },
      { label: 'R2', value: r2 }
    ];
    const numericValues = entries.map((e) => (typeof e.value === 'number' ? Math.abs(e.value) : 0));
    const max = Math.max(...numericValues, 1);

    return entries.map((entry) => {
      const value = typeof entry.value === 'number' ? entry.value : undefined;
      const width = value !== undefined ? (Math.abs(value) / max) * 100 : 0;
      return {
        label: entry.label,
        value,
        width,
        display: value !== undefined && Number.isFinite(value) ? value.toFixed(3) : 'n/a',
        isPositive: value === undefined ? true : value >= 0
      };
    });
  }

  get radarAxes(): string[] {
    return ['RMSE', 'MAE', 'R2'];
  }

  get radarPolygonPoints(): string {
    const scores = this.getRadarScores();
    return scores
      .map((score, i) => this.radarPoint(score, i, this.radarAxes.length))
      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(' ');
  }

  get radarPoints(): { x: number; y: number }[] {
    const scores = this.getRadarScores();
    return scores.map((score, i) => this.radarPoint(score, i, this.radarAxes.length));
  }

  get radarGridPolygons(): string[] {
    const levels = [0.35, 0.65, 1];
    return levels.map((level) =>
      this.radarAxes
        .map((_, i) => this.radarPoint(level, i, this.radarAxes.length))
        .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
        .join(' ')
    );
  }

  get gaugeR2Width(): number {
    const r2 = typeof this.evalMetrics.r2 === 'number' ? this.evalMetrics.r2 : 0;
    return this.clamp01(r2) * 100;
  }

  get radarLabels(): { label: string; x: number; y: number }[] {
    const radius = 88;
    return this.radarAxes.map((label, i) => {
      const point = this.polarToCartesian(radius + 6, i, this.radarAxes.length);
      return { label, x: point.x + 100, y: point.y + 100 };
    });
  }

  get modelRmseBars(): { model: string; label: string; rmse?: number; width: number; display: string }[] {
    const order = ['ET', 'RF', 'GBM', 'PRF'];
    const labels: Record<string, string> = {
      ET: 'ExtraTreesRegressor',
      RF: 'RandomForestRegressor',
      GBM: 'GradientBoostingRegressor',
      PRF: 'RandomForest pseudo'
    };
    const entries = order.map((model) => {
      const best = this.jobGridBest?.[model];
      const rmse = typeof best?.rmse === 'number' ? best.rmse : this.getBestRmseFromGrid(model);
      return { model, label: labels[model] ?? model, rmse };
    });
    const numeric = entries.map((e) => (typeof e.rmse === 'number' ? e.rmse : 0));
    const max = Math.max(...numeric, 1);
    return entries.map((e) => {
      const width = e.rmse !== undefined ? (e.rmse / max) * 100 : 0;
      return {
        ...e,
        width,
        display: e.rmse !== undefined && Number.isFinite(e.rmse) ? e.rmse.toFixed(3) : 'n/a'
      };
    });
  }

  get lineChartSeries(): {
    model: string;
    label: string;
    points: { x: number; y: number; est: number; rmse: number }[];
    poly: string;
  }[] {
    const order = ['ET', 'RF', 'GBM', 'PRF'];
    const labels: Record<string, string> = {
      ET: 'ExtraTreesRegressor',
      RF: 'RandomForestRegressor',
      GBM: 'GradientBoostingRegressor',
      PRF: 'RandomForest pseudo'
    };
    const grouped = this.groupGridByModel();
    const series: { model: string; label: string; points: { x: number; y: number; est: number; rmse: number }[]; poly: string }[] = [];
    for (const model of order) {
      const entries = grouped.get(model);
      if (!entries || !entries.length) {
        continue;
      }
      const label = labels[model] ?? model;
      const poly = entries.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      series.push({ model, label, points: entries, poly });
    }
    return series;
  }

  get boxPlotData(): { model: string; label: string; stats?: { min: number; q1: number; median: number; q3: number; max: number } }[] {
    const order = ['ET', 'RF', 'GBM', 'PRF'];
    const labels: Record<string, string> = {
      ET: 'ExtraTreesRegressor',
      RF: 'RandomForestRegressor',
      GBM: 'GradientBoostingRegressor',
      PRF: 'RandomForest pseudo'
    };
    return order.map((model) => {
      const values = this.getRmsesForModel(model);
      const stats = values.length ? this.computeBoxPlot(values) : undefined;
      return { model, label: labels[model] ?? model, stats };
    });
  }

  get hasBoxPlotData(): boolean {
    return this.boxPlotData.some((b) => Boolean(b.stats));
  }

  get hasModelRmseData(): boolean {
    return this.modelRmseBars.some((m) => typeof m.rmse === 'number' && Number.isFinite(m.rmse));
  }

  get hasLineChartData(): boolean {
    return this.lineChartSeries.length > 0;
  }

  get bestHyperParamsEntries(): { key: string; value: unknown }[] {
    const params = (this.jobTraining as { best_params?: Record<string, unknown> })?.best_params ?? {};
    return Object.entries(params)
      .filter(([key]) => key !== 'model__embedded_model')
      .map(([key, value]) => ({
        key: key.replace(/^model__/, '').replace(/_/g, ' '),
        value
      }));
  }

  get bestEmbeddedModel(): string | undefined {
    const params = (this.jobTraining as { best_params?: Record<string, unknown> })?.best_params ?? {};
    const embedded = params['model__embedded_model'];
    return typeof embedded === 'string' ? embedded : undefined;
  }

  get heatmapGrid():
    | {
        model: string;
        depths: number[];
        ests: number[];
        cells: Record<number, Record<number, { rmse?: number; display: string; color: string }>>;
      }
    | undefined {
    const model = this.bestEmbeddedModel ?? this.getModelWithMostGridResults();
    if (!model) {
      return undefined;
    }
    const entries = this.getGridEntriesForModel(model).filter(
      (e): e is { depth: number; est: number; rmse: number } =>
        e.depth !== undefined && e.est !== undefined && e.rmse !== undefined
    );
    if (!entries.length) {
      return undefined;
    }
    const depths = Array.from(new Set(entries.map((e) => e.depth))).sort((a, b) => a - b);
    const ests = Array.from(new Set(entries.map((e) => e.est))).sort((a, b) => a - b);
    const rmses = entries.map((e) => e.rmse);
    const min = Math.min(...rmses);
    const max = Math.max(...rmses);
    const span = max - min || 1;
    const cells: Record<number, Record<number, { rmse?: number; display: string; color: string }>> = {};
    for (const depth of depths) {
      cells[depth] = {};
      for (const est of ests) {
        const matching = entries.filter((e) => e.depth === depth && e.est === est);
        const rmse =
          matching.length > 0
            ? matching.reduce((sum, e) => sum + e.rmse, 0) / (matching.length || 1)
            : undefined;
        const intensity = rmse !== undefined ? 1 - (rmse - min) / span : 0;
        const alpha = 0.15 + Math.max(0, Math.min(1, intensity)) * 0.7;
        cells[depth][est] = {
          rmse,
          display: rmse !== undefined && Number.isFinite(rmse) ? rmse.toFixed(3) : 'n/a',
          color: rmse !== undefined ? `rgba(37, 99, 235, ${alpha.toFixed(3)})` : '#f8fafc'
        };
      }
    }
    return { model, depths, ests, cells };
  }

  get importanceLine():
    | {
        points: { x: number; y: number; thr: number; rmse: number }[];
        poly: string;
        best?: { thr: number; rmse: number };
        model: string;
      }
    | undefined {
    const model = this.bestEmbeddedModel ?? this.getModelWithMostGridResults();
    if (!model) {
      return undefined;
    }
    const aggregated = this.aggregateRmseByParam(model, 'importance');
    if (!aggregated.length) {
      return undefined;
    }
    const values = aggregated.map((a) => a.rmse);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const width = 260;
    const height = 140;
    const padX = 24;
    const padY = 20;
    const usableW = width - padX * 2;
    const usableH = height - padY * 2;
    const step = aggregated.length > 1 ? usableW / (aggregated.length - 1) : 0;
    const points = aggregated.map((entry, idx) => {
      const x = padX + idx * step;
      const norm = (entry.rmse - min) / span;
      const y = padY + usableH - norm * usableH;
      return { x, y, thr: entry.value, rmse: entry.rmse };
    });
    const best = aggregated.reduce<{ thr: number; rmse: number } | undefined>((acc, curr) => {
      if (!acc || curr.rmse < acc.rmse) {
        return { thr: curr.value, rmse: curr.rmse };
      }
      return acc;
    }, undefined);
    return { points, poly: points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '), best, model };
  }

  get minSamplesBars():
    | {
        model: string;
        bars: { label: string; rmse: number; width: number; display: string }[];
        hasData: boolean;
      }
    | undefined {
    const model = this.bestEmbeddedModel ?? this.getModelWithMostGridResults();
    if (!model) {
      return undefined;
    }
    const aggregated = this.aggregateRmseByParam(model, 'leaf');
    if (!aggregated.length) {
      return { model, bars: [], hasData: false };
    }
    const values = aggregated.map((a) => a.rmse);
    const max = Math.max(...values, 1);
    const bars = aggregated.map((a) => ({
      label: a.value.toString(),
      rmse: a.rmse,
      width: (a.rmse / max) * 100,
      display: Number.isFinite(a.rmse) ? a.rmse.toFixed(3) : 'n/a'
    }));
    return { model, bars, hasData: bars.some((b) => Number.isFinite(b.rmse)) };
  }

  get hasHyperParamViz(): boolean {
    return Boolean(this.heatmapGrid || this.importanceLine || this.minSamplesBars?.hasData);
  }

  private getRadarScores(): number[] {
    const { rmse, mae, r2 } = this.evalMetrics;
    const lowerMetrics = [rmse, mae].filter((v): v is number => typeof v === 'number' && v >= 0);
    const maxLower = Math.max(...lowerMetrics, 1);
    const lowerScore = (val?: number) => {
      if (typeof val !== 'number' || val < 0) {
        return 0.5;
      }
      return 1 / (1 + val / maxLower);
    };
    const r2Score = typeof r2 === 'number' ? this.clamp01(r2) : 0;
    return [lowerScore(rmse), lowerScore(mae), r2Score];
  }

  private radarPoint(score: number, index: number, total: number): { x: number; y: number } {
    const center = 100;
    const radius = 80 * this.clamp01(score);
    const { x, y } = this.polarToCartesian(radius, index, total);
    return { x: center + x, y: center + y };
  }

  private polarToCartesian(radius: number, index: number, total: number): { x: number; y: number } {
    const angleDeg = -90 + (360 / total) * index;
    const angleRad = (angleDeg * Math.PI) / 180;
    return { x: radius * Math.cos(angleRad), y: radius * Math.sin(angleRad) };
  }

  private clamp01(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }
    return Math.max(0, Math.min(1, value));
  }

  private getGridEntriesForModel(model: string): {
    rmse?: number;
    depth?: number;
    est?: number;
    importance?: number;
    leaf?: number;
  }[] {
    const results = Array.isArray(this.jobGridResults) ? this.jobGridResults : [];
    return results
      .filter((entry) => this.getModelName(entry) === model)
      .map((entry) => ({
        rmse: this.getRmse(entry),
        depth: this.getNumericParam(entry, 'model__max_depth'),
        est: this.getNumericParam(entry, 'model__n_estimators'),
        importance: this.getNumericParam(entry, 'model__importance_threshold'),
        leaf: this.getNumericParam(entry, 'model__min_samples_leaf')
      }));
  }

  private aggregateRmseByParam(
    model: string,
    key: 'importance' | 'leaf'
  ): { value: number; rmse: number }[] {
    const entries = this.getGridEntriesForModel(model);
    const picker = (entry: {
      importance?: number;
      leaf?: number;
      rmse?: number;
    }): number | undefined => entry[key];
    const map = new Map<number, number[]>();
    for (const entry of entries) {
      const val = picker(entry);
      if (val === undefined || entry.rmse === undefined || !Number.isFinite(entry.rmse)) {
        continue;
      }
      const arr = map.get(val) ?? [];
      arr.push(entry.rmse);
      map.set(val, arr);
    }
    return Array.from(map.entries())
      .map(([value, rmses]) => ({
        value,
        rmse: rmses.reduce((sum, v) => sum + v, 0) / (rmses.length || 1)
      }))
      .sort((a, b) => a.value - b.value);
  }

  private getModelWithMostGridResults(): string | undefined {
    const results = Array.isArray(this.jobGridResults) ? this.jobGridResults : [];
    const counts = new Map<string, number>();
    for (const entry of results) {
      const model = this.getModelName(entry);
      if (!model) continue;
      counts.set(model, (counts.get(model) ?? 0) + 1);
    }
    let best: { model: string; count: number } | undefined;
    for (const [model, count] of counts.entries()) {
      if (!best || count > best.count) {
        best = { model, count };
      }
    }
    return best?.model;
  }

  private getModelName(entry: { params?: Record<string, unknown> }): string | undefined {
    const model = (entry?.params as Record<string, unknown> | undefined)?.['model__embedded_model'];
    return typeof model === 'string' ? model : undefined;
  }

  private getRmse(entry: { rmse?: number }): number | undefined {
    return typeof entry?.rmse === 'number' ? entry.rmse : undefined;
  }

  private getNumericParam(entry: { params?: Record<string, unknown> }, key: string): number | undefined {
    const val = (entry?.params as Record<string, unknown> | undefined)?.[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
    if (typeof val === 'string') {
      const parsed = Number(val);
      return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
  }

  private getBestRmseFromGrid(model: string): number | undefined {
    const values = this.getRmsesForModel(model);
    if (!values.length) {
      return undefined;
    }
    return Math.min(...values);
  }

  private getRmsesForModel(model: string): number[] {
    const results = Array.isArray(this.jobGridResults) ? this.jobGridResults : [];
    return results
      .filter((entry) => this.getModelName(entry) === model)
      .map((entry) => this.getRmse(entry))
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  }

  private groupGridByModel(): Map<string, { x: number; y: number; est: number; rmse: number }[]> {
    const results = Array.isArray(this.jobGridResults) ? this.jobGridResults : [];
    const byModel = new Map<string, { x: number; y: number; est: number; rmse: number }[]>();
    const entries: { model: string; est: number; rmse: number }[] = [];
    for (const entry of results) {
      const model = this.getModelName(entry);
      const est = this.getNumericParam(entry, 'model__n_estimators');
      const rmse = this.getRmse(entry);
      if (!model || est === undefined || rmse === undefined) {
        continue;
      }
      entries.push({ model, est, rmse });
    }
    if (!entries.length) {
      return byModel;
    }
    const minEst = Math.min(...entries.map((e) => e.est));
    const maxEst = Math.max(...entries.map((e) => e.est));
    const minRmse = Math.min(...entries.map((e) => e.rmse));
    const maxRmse = Math.max(...entries.map((e) => e.rmse));
    const spanEst = maxEst - minEst || 1;
    const spanRmse = maxRmse - minRmse || 1;
    for (const { model, est, rmse } of entries) {
      const x = 20 + ((est - minEst) / spanEst) * 200;
      const y = 120 - ((rmse - minRmse) / spanRmse) * 100;
      const arr = byModel.get(model) ?? [];
      arr.push({ x, y, est, rmse });
      byModel.set(model, arr);
    }
    for (const [model, arr] of byModel.entries()) {
      arr.sort((a, b) => a.est - b.est);
      byModel.set(model, arr);
    }
    return byModel;
  }

  private computeBoxPlot(values: number[]): { min: number; q1: number; median: number; q3: number; max: number } {
    if (!values.length) {
      return { min: 0, q1: 0, median: 0, q3: 0, max: 0 };
    }
    const sorted = [...values].sort((a, b) => a - b);
    const q = (p: number) => {
      const pos = (sorted.length - 1) * p;
      const base = Math.floor(pos);
      const rest = pos - base;
      if (sorted[base + 1] !== undefined) {
        return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
      }
      return sorted[base];
    };
    return {
      min: sorted[0],
      q1: q(0.25),
      median: q(0.5),
      q3: q(0.75),
      max: sorted[sorted.length - 1]
    };
  }

  // boxplot helpers for template
  boxScale(value: number, min: number, max: number): number {
    if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
      return 0;
    }
    return ((value - min) / (max - min)) * 100;
  }

  boxWidth(q1: number, q3: number, min: number, max: number): number {
    const start = this.boxScale(q1, min, max);
    const end = this.boxScale(q3, min, max);
    return Math.max(2, end - start);
  }
}
