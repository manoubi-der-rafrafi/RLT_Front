import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class TrainerService {
  // Change to your deployed backend URL if needed.
  private readonly baseUrl = 'http://localhost:8000';

  constructor(private http: HttpClient) {}

  uploadCsv(target: string, file: File, delimiter?: string): Observable<unknown> {
    const formData = new FormData();
    formData.append('target', target);
    formData.append('csv_file', file, file.name);
    if (delimiter) {
      formData.append('delimiter', delimiter);
      formData.append('sep', delimiter); // some backends expect "sep" or "delimiter"
      formData.append('separator', delimiter);
    }

    return this.http.post<{ job_id: string; status: string; message?: string }>(`${this.baseUrl}/csv`, formData);
  }

  listModels(): Observable<{ models: string[] }> {
    return this.http.get<{ models: string[] }>(`${this.baseUrl}/models`);
  }

  getModelFeatures(modelName: string): Observable<{
    model: string;
    schema: {
      feature_names?: string[];
      features?: { name: string; type?: string; mapping?: Record<string, number> }[];
      [key: string]: unknown;
    };
  }> {
    return this.http.get<{
      model: string;
      schema: {
        feature_names?: string[];
        features?: { name: string; type?: string; mapping?: Record<string, number> }[];
        [key: string]: unknown;
      };
    }>(`${this.baseUrl}/models/${modelName}/features`);
  }

  predict(body: { model_name: string; features: Record<string, unknown> | unknown[] }): Observable<{
    model: string;
    raw_prediction: number | null;
    mapped_prediction: string | number | null;
    used_features: string[];
  }> {
    return this.http.post<{
      model: string;
      raw_prediction: number | null;
      mapped_prediction: string | number | null;
      used_features: string[];
    }>(`${this.baseUrl}/predict`, body);
  }

  getJobByTarget(target: string): Observable<{ target: string; job: unknown }> {
    return this.http.get<{ target: string; job: unknown }>(`${this.baseUrl}/jobs/by-target/${encodeURIComponent(target)}`);
  }

  jobStatus(jobId: string): Observable<{
    job_id: string;
    job: {
      status: string;
      progress?: number;
      training?: unknown;
      evaluation?: unknown;
      model_path?: string;
      target_mapping?: Record<string, string | number>;
      metadata?: unknown;
      error?: string;
      [key: string]: unknown;
    };
  }> {
    return this.http.get<{
      job_id: string;
      job: {
        status: string;
        progress?: number;
        training?: unknown;
        evaluation?: unknown;
        model_path?: string;
        target_mapping?: Record<string, string | number>;
        metadata?: unknown;
        error?: string;
        [key: string]: unknown;
      };
    }>(`${this.baseUrl}/jobs/${jobId}`, {
      headers: {
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache'
      },
      params: {
        t: Date.now().toString() // bust cache proxies
      }
    });
  }

  saveJob(jobPayload: unknown): Observable<{ ok: boolean; path?: string }> {
    // backend expects { job_id, job: {...} } or directly the job object
    return this.http.post<{ ok: boolean; path?: string }>(`${this.baseUrl}/jobs/save`, jobPayload);
  }
}
