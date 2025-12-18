import { Component, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { TrainerService } from './trainer.service';
import { Subscription, timer, of } from 'rxjs';
import { switchMap, catchError } from 'rxjs/operators';

type TrainerForm = FormGroup<{
  target: FormControl<string>;
  file: FormControl<File | null>;
}>;

@Component({
  selector: 'app-rlt-trainer',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule],
  templateUrl: './rlt-trainer.component.html',
  styleUrls: ['./rlt-trainer.component.css']
})
export class RltTrainerComponent implements OnDestroy {
  form: TrainerForm;
  selectedFileName = '';
  showTargetField = false;
  csvHeaders: string[] = [];
  detectedDelimiter: string | null = null;
  isSubmitting = false;
  successMessage = '';
  errorMessage = '';
  entriesCount: number | null = null;
  trainingSummary?: unknown;
  evaluation?: unknown;
  modelPath?: string;
  targetMapping?: Record<string, string | number>;
  metadata?: unknown;
  rawJobPayload?: string;
  gridResultsRaw?: { params?: Record<string, unknown>; mean_score_neg_mse?: number; rmse?: number }[];
  gridBestByModel?: Record<string, { params?: Record<string, unknown>; mean_score_neg_mse?: number; rmse?: number }>;
  jobSavedPath?: string;
  jobSaveError?: string;
  jobSaveInProgress = false;
  jobId: string | null = null;
  jobStatus: string | null = null;
  jobMessage: string | null = null;
  jobProgress: number | null = null;
  jobError: string | null = null;
  currentGrid?: {
    idx?: number;
    total?: number;
    result?: { params?: Record<string, unknown>; mean_score_neg_mse?: number; rmse?: number };
  };
  private jobPollSub?: Subscription;
  private readonly modelOrder = ['ET', 'RF', 'GBM', 'PRF'];
  private readonly modelLabels: Record<string, string> = {
    ET: 'ExtraTreesRegressor',
    RF: 'RandomForestRegressor',
    GBM: 'GradientBoostingRegressor',
    PRF: 'RandomForest pseudo (max_features=0.7, bootstrap)'
  };

  constructor(private fb: FormBuilder, private trainerService: TrainerService) {
    this.form = this.fb.group({
      target: this.fb.nonNullable.control('', {
        validators: [Validators.required, Validators.maxLength(150)]
      }),
      file: this.fb.control<File | null>(null, { validators: [Validators.required] })
    });
  }

  // ---------- Derived data ----------
  get targetMappingEntries(): { key: string; value: string | number }[] {
    return Object.entries(this.targetMapping ?? {}).map(([key, value]) => ({ key, value }));
  }

  get bestParamsEntries(): { key: string; value: unknown }[] {
    const params = (this.trainingSummary as { best_params?: Record<string, unknown> })?.best_params ?? {};
    return Object.entries(params).map(([key, value]) => ({ key, value }));
  }

  get bestEmbeddedModel(): string | undefined {
    const params = (this.trainingSummary as { best_params?: Record<string, unknown> })?.best_params ?? {};
    const embedded = params['model__embedded_model'];
    return typeof embedded === 'string' ? embedded : undefined;
  }

  get bestHyperParamsEntries(): { key: string; value: unknown }[] {
    const params = (this.trainingSummary as { best_params?: Record<string, unknown> })?.best_params ?? {};
    return Object.entries(params)
      .filter(([key]) => key !== 'model__embedded_model')
      .map(([key, value]) => ({
        key: key.replace(/^model__/, '').replace(/_/g, ' '),
        value
      }));
  }

  get bestModelsByType(): {
    model: string;
    label: string;
    params: { key: string; value: unknown }[];
    meanScore?: number;
    rmse?: number;
  }[] {
    const source = this.gridBestByModel ?? {};
    return this.modelOrder
      .map((model) => {
        const data = source[model];
        if (!data) {
          return null;
        }
        const params = data?.params ?? {};
        const formattedParams = Object.entries(params)
          .filter(([key]) => key !== 'model__embedded_model')
          .map(([key, value]) => ({
            key: key.replace(/^model__/, '').replace(/_/g, ' '),
            value
          }));
        return {
          model,
          label: this.modelLabels[model] ?? model,
          params: formattedParams,
          meanScore: data?.mean_score_neg_mse,
          rmse: data?.rmse
        };
      })
      .filter((v): v is NonNullable<typeof v> => Boolean(v));
  }

  get bestScore(): number | undefined {
    const training = this.trainingSummary as { best_score?: number };
    return training?.best_score;
  }

  get splitInfo(): { train?: number; test?: number } {
    const training = this.trainingSummary as { split?: { train_size?: number; test_size?: number } };
    const split = training?.split;
    return {
      train: split?.train_size,
      test: split?.test_size
    };
  }

  get evalMetrics(): { rmse?: number; mae?: number; r2?: number } {
    const evalObj = this.evaluation as { rmse?: number; mae?: number; r2?: number };
    return evalObj ?? {};
  }

  // Performance charts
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

  get hyperSelectedModel(): string | undefined {
    return this.bestEmbeddedModel ?? this.bestModelsByType[0]?.model ?? this.getModelWithMostGridResults();
  }

  get heatmapGrid():
    | {
        model: string;
        depths: number[];
        ests: number[];
        cells: Record<number, Record<number, { rmse?: number; display: string; color: string }>>;
      }
    | undefined {
    const model = this.hyperSelectedModel;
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
    const model = this.hyperSelectedModel;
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

    return {
      points,
      poly: points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '),
      best,
      model
    };
  }

  get minSamplesBars():
    | {
        model: string;
        bars: { label: string; rmse: number; width: number; display: string }[];
        hasData: boolean;
      }
    | undefined {
    const model = this.hyperSelectedModel;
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

  get gridSearchTable(): {
    rank: number;
    model: string;
    rmse?: number;
    score?: number;
    params?: Record<string, unknown>;
  }[] {
    const results = Array.isArray(this.gridResultsRaw) ? this.gridResultsRaw : [];
    if (!results.length) {
      return [];
    }
    const sorted = [...results].sort((a, b) => {
      const ra = this.getRmse(a);
      const rb = this.getRmse(b);
      if (ra !== undefined && rb !== undefined && ra !== rb) {
        return ra - rb; // lower rmse first
      }
      const sa = typeof a.mean_score_neg_mse === 'number' ? a.mean_score_neg_mse : -Infinity;
      const sb = typeof b.mean_score_neg_mse === 'number' ? b.mean_score_neg_mse : -Infinity;
      return sb - sa; // higher score next
    });
    const limited = sorted.slice(0, 8);
    return limited.map((entry, idx) => ({
      rank: idx + 1,
      model: this.getModelName(entry) ?? 'n/a',
      rmse: this.getRmse(entry),
      score: typeof entry.mean_score_neg_mse === 'number' ? entry.mean_score_neg_mse : undefined,
      params: (entry?.params as Record<string, unknown>) ?? undefined
    }));
  }

  get isJobRunning(): boolean {
    return Boolean(this.jobStatus && !this.isTerminalStatus(this.jobStatus));
  }

  // Model comparison charts
  get modelRmseBars(): { model: string; label: string; rmse?: number; width: number; display: string }[] {
    const entries = this.modelOrder.map((model) => {
      const best = this.gridBestByModel?.[model];
      const rmse = typeof best?.rmse === 'number' ? best.rmse : this.getBestRmseFromGrid(model);
      return { model, label: this.modelLabels[model] ?? model, rmse };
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
    const grouped = this.groupGridByModel();
    const series: { model: string; label: string; points: { x: number; y: number; est: number; rmse: number }[]; poly: string }[] = [];
    for (const model of this.modelOrder) {
      const entries = grouped.get(model);
      if (!entries || !entries.length) {
        continue;
      }
      const label = this.modelLabels[model] ?? model;
      const poly = entries.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      series.push({ model, label, points: entries, poly });
    }
    return series;
  }

  get boxPlotData(): { model: string; label: string; stats?: { min: number; q1: number; median: number; q3: number; max: number } }[] {
    return this.modelOrder.map((model) => {
      const values = this.getRmsesForModel(model);
      const stats = values.length ? this.computeBoxPlot(values) : undefined;
      return { model, label: this.modelLabels[model] ?? model, stats };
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

  // ---------- Events ----------
  onFileChange(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0] ?? null;

    if (!file) {
      this.form.get('file')?.setValue(null);
      this.selectedFileName = '';
      this.showTargetField = false;
      this.csvHeaders = [];
      this.detectedDelimiter = null;
      this.form.get('target')?.reset('');
      return;
    }

    // Accept only CSV mime types / extensions
    const isCsv = file.type === 'text/csv' || file.name.toLowerCase().endsWith('.csv');
    if (!isCsv) {
      this.form.get('file')?.setErrors({ invalidType: true });
      this.selectedFileName = '';
      this.showTargetField = false;
      this.csvHeaders = [];
      this.detectedDelimiter = null;
      this.form.get('target')?.reset('');
      return;
    }

    this.form.get('file')?.setValue(file);
    this.form.get('file')?.setErrors(null);
    this.selectedFileName = file.name;
    this.readCsvHeaders(file)
      .then(({ headers, delimiter }) => {
        this.csvHeaders = headers;
        this.detectedDelimiter = delimiter;
        this.showTargetField = true;
      })
      .catch(() => {
        this.csvHeaders = [];
        this.detectedDelimiter = null;
        this.showTargetField = true; // still allow manual target entry if headers not parsed
      });
  }

  onSubmit(): void {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    const { target, file } = this.form.getRawValue();
    if (!file) {
      this.form.get('file')?.setErrors({ required: true });
      return;
    }
    const normalizedTarget = target?.trim().replace(/^['"]+|['"]+$/g, '') ?? '';
    this.form.get('target')?.setValue(normalizedTarget);

    this.isSubmitting = true;
    this.successMessage = '';
    this.errorMessage = '';
    this.entriesCount = null;
    this.trainingSummary = undefined;
    this.evaluation = undefined;
    this.modelPath = undefined;
    this.targetMapping = undefined;
    this.metadata = undefined;
    this.gridResultsRaw = undefined;
    this.gridBestByModel = undefined;
    this.rawJobPayload = undefined;
    this.jobSavedPath = undefined;
    this.jobSaveError = undefined;
    this.jobSaveInProgress = false;
    this.jobId = null;
    this.jobStatus = null;
    this.jobMessage = null;
    this.jobProgress = null;
    this.jobError = null;
    this.jobPollSub?.unsubscribe();

    this.normalizeCsvFileForBackend(file, this.detectedDelimiter)
      .then((normalizedFile) => {
        const delimiterForBackend = this.detectedDelimiter === ';' ? ',' : this.detectedDelimiter ?? undefined;
        this.trainerService.uploadCsv(normalizedTarget, normalizedFile, delimiterForBackend).subscribe({
          next: (res) => {
            this.jobId = (res as { job_id?: string }).job_id ?? null;
            this.jobStatus = (res as { status?: string }).status ?? null;
            this.jobMessage = (res as { message?: string }).message ?? null;
            this.successMessage = this.jobMessage ?? 'Fichier envoye, job lance.';
            console.log('[uploadCsv] response', res);
            if (this.jobId) {
              this.startJobPolling(this.jobId);
            } else {
              console.warn('[uploadCsv] aucun job_id retourne, polling non demarre');
            }
            this.isSubmitting = false;
          },
          error: (err) => {
            const detail = (err?.error as { detail?: string })?.detail;
            this.errorMessage = detail ?? 'Erreur lors de lenvoi du fichier.';
            this.entriesCount = null;
            this.trainingSummary = undefined;
            this.evaluation = undefined;
            this.modelPath = undefined;
            this.targetMapping = undefined;
            this.jobId = null;
            this.jobStatus = null;
            this.jobMessage = null;
            this.jobProgress = null;
            this.jobError = null;
            console.error('[uploadCsv] error', err);
            console.error(err);
            this.isSubmitting = false;
          }
        });
      })
      .catch((err) => {
        console.error('[uploadCsv] normalization error', err);
        this.errorMessage = 'Erreur lors de la preparation du fichier CSV.';
        this.isSubmitting = false;
      });
  }

  ngOnDestroy(): void {
    this.jobPollSub?.unsubscribe();
  }

  // ---------- Helpers ----------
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
    return {
      x: radius * Math.cos(angleRad),
      y: radius * Math.sin(angleRad)
    };
  }

  private clamp01(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }
    return Math.max(0, Math.min(1, value));
  }

  private startJobPolling(jobId: string): void {
    this.jobPollSub?.unsubscribe();
    this.jobPollSub = timer(0, 3000)
      .pipe(
        switchMap(() => {
          console.log('[job poll] tick');
          return this.trainerService.jobStatus(jobId).pipe(
            catchError((err) => {
              console.error('[job poll] error', err);
              this.errorMessage = (err?.error as { detail?: string })?.detail ?? 'Erreur lors du suivi du job.';
              return of(null); // continue polling despite errors
            })
          );
        })
      )
      .subscribe({
        next: (res) => {
          if (!res) {
            return;
          }
          const job = (res as { job?: any; status?: string }).job ?? res;
          const status = job?.status ?? (res as { status?: string }).status ?? null;
          console.log('[job poll]', res);
          this.jobStatus = status;
          this.jobProgress = typeof job?.progress === 'number' ? job.progress : null;
          this.trainingSummary = job?.training ?? this.trainingSummary;
          this.evaluation = job?.evaluation ?? this.evaluation;
          this.modelPath = job?.model_path ?? this.modelPath;
          this.targetMapping = job?.target_mapping ?? this.targetMapping;
          this.metadata = job?.metadata ?? this.metadata;
          this.gridResultsRaw = Array.isArray(job?.grid_results) ? job.grid_results : this.gridResultsRaw;
          const bestFromGrid = this.buildGridBestFromResults(job?.grid_results);
          this.gridBestByModel = job?.grid_best_by_model ?? bestFromGrid ?? this.gridBestByModel;
          this.currentGrid = job?.current_grid ?? this.currentGrid;
          this.rawJobPayload = this.stringifyFilteredPayload(res);
          this.jobError = job?.error ?? null;
          if (this.isTerminalStatus(status)) {
            this.currentGrid = undefined;
            const payloadForSave = this.parseRawJobPayload() ?? res ?? job;
            if (!this.jobSavedPath && !this.jobSaveInProgress && payloadForSave) {
              this.saveJobSnapshot(payloadForSave);
            }
            this.jobPollSub?.unsubscribe();
          }
        },
        error: (err) => {
          const detail = (err?.error as { detail?: string })?.detail;
          this.errorMessage = detail ?? 'Erreur lors du suivi du job.';
          console.error('[job poll] error', err);
          this.jobPollSub?.unsubscribe();
        }
      });
  }

  private isTerminalStatus(status: string | null): boolean {
    if (!status) {
      return false;
    }
    const norm = status.toLowerCase();
    return ['done', 'completed', 'success', 'finished', 'failed', 'error'].includes(norm);
  }

  private readCsvHeaders(file: File): Promise<{ headers: string[]; delimiter: string | null }> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => {
        const text = (reader.result as string) ?? '';
        const firstLine = text.split(/\r?\n/).find((line) => line.trim().length > 0) ?? '';
        const delimiter = firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';
        const headers = firstLine
          .split(delimiter)
          .map((h) => h.trim().replace(/^\ufeff/, '').replace(/^['"]+|['"]+$/g, '')) // strip BOM + wrapping quotes
          .filter((h) => h.length > 0);
        resolve({ headers: Array.from(new Set(headers)), delimiter });
      };
      reader.readAsText(file.slice(0, 10000), 'utf-8'); // read a small chunk to get headers
    });
  }

  private normalizeCsvFileForBackend(file: File, delimiter: string | null): Promise<File> {
    if (delimiter !== ';') {
      return Promise.resolve(file);
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => {
        const text = (reader.result as string) ?? '';
        const converted = text.replace(/;/g, ',');
        const newName = file.name.replace(/\.csv$/i, '_comma.csv');
        resolve(new File([converted], newName, { type: file.type || 'text/csv' }));
      };
      reader.readAsText(file);
    });
  }

  private getBestRmseFromGrid(model: string): number | undefined {
    const values = this.getRmsesForModel(model);
    if (!values.length) {
      return undefined;
    }
    return Math.min(...values);
  }

  private getRmsesForModel(model: string): number[] {
    const results = Array.isArray(this.gridResultsRaw) ? this.gridResultsRaw : [];
    return results
      .filter((entry) => this.getModelName(entry) === model)
      .map((entry) => this.getRmse(entry))
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  }

  private groupGridByModel(): Map<string, { x: number; y: number; est: number; rmse: number }[]> {
    const results = Array.isArray(this.gridResultsRaw) ? this.gridResultsRaw : [];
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

  private getGridEntriesForModel(model: string): {
    rmse?: number;
    depth?: number;
    est?: number;
    importance?: number;
    leaf?: number;
  }[] {
    const results = Array.isArray(this.gridResultsRaw) ? this.gridResultsRaw : [];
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
    const results = Array.isArray(this.gridResultsRaw) ? this.gridResultsRaw : [];
    const counts = new Map<string, number>();
    for (const entry of results) {
      const model = this.getModelName(entry);
      if (!model) {
        continue;
      }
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

  private buildGridBestFromResults(
    gridResults: { params?: Record<string, unknown>; mean_score_neg_mse?: number; rmse?: number }[] | undefined
  ): Record<string, { params?: Record<string, unknown>; mean_score_neg_mse?: number; rmse?: number }> | undefined {
    if (!Array.isArray(gridResults)) {
      return undefined;
    }
    const best: Record<string, { params?: Record<string, unknown>; mean_score_neg_mse?: number; rmse?: number }> = {};
    for (const entry of gridResults) {
      const model = (entry?.params as Record<string, unknown> | undefined)?.['model__embedded_model'];
      if (typeof model !== 'string' || !this.modelOrder.includes(model)) {
        continue;
      }
      const current = best[model];
      const candidateScore = entry.mean_score_neg_mse;
      const candidateRmse = entry.rmse;
      if (!current) {
        best[model] = entry;
        continue;
      }
      const currentScore = current.mean_score_neg_mse;
      const currentRmse = current.rmse;
      const betterScore =
        typeof candidateScore === 'number' && (typeof currentScore !== 'number' || candidateScore > currentScore);
      const tieScore = typeof candidateScore === 'number' && candidateScore === currentScore;
      const betterRmse =
        typeof candidateRmse === 'number' && (typeof currentRmse !== 'number' || candidateRmse < currentRmse);
      if (betterScore || (tieScore && betterRmse)) {
        best[model] = entry;
      }
    }
    return best;
  }

  private stringifyFilteredPayload(payload: unknown): string {
    try {
      const filtered = this.filterJobGridResults(payload);
      return JSON.stringify(filtered, null, 2);
    } catch {
      return String(payload);
    }
  }

  private filterJobGridResults(payload: unknown): unknown {
    if (!payload || typeof payload !== 'object') {
      return payload;
    }
    const base = Array.isArray(payload) ? [...payload] : { ...(payload as any) };
    const jobObj = (payload as any).job ?? payload;
    if (!jobObj || typeof jobObj !== 'object') {
      return base;
    }
    const jobClone = { ...(jobObj as any) };
    const bestGrid = this.buildGridBestFromResults(jobClone.grid_results);
    if (bestGrid) {
      const ordered = this.modelOrder.map((m) => bestGrid[m]).filter((entry) => !!entry);
      jobClone.grid_results = ordered;
    }
    if ((base as any).job) {
      (base as any).job = jobClone;
      return base;
    }
    return jobClone;
  }

  private parseRawJobPayload(): unknown {
    if (!this.rawJobPayload) {
      return undefined;
    }
    try {
      return JSON.parse(this.rawJobPayload);
    } catch {
      return undefined;
    }
  }

  private saveJobSnapshot(payload: unknown): void {
    this.jobSaveInProgress = true;
    this.jobSaveError = undefined;
    this.trainerService.saveJob(payload).subscribe({
      next: (res) => {
        this.jobSavedPath = (res as { path?: string })?.path;
        this.jobSaveInProgress = false;
      },
      error: (err) => {
        const detail = (err?.error as { detail?: string })?.detail;
        this.jobSaveError = detail ?? 'Impossible de sauvegarder le job.';
        this.jobSaveInProgress = false;
      }
    });
  }
}
