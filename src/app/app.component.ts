import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { TrainerService } from './pages/rlt-trainer/trainer.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterOutlet, RouterLink],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css'
})
export class AppComponent {
  title = 'rlt-frontend';
  models: string[] = [];
  modelsError = '';
  modelsLoading = false;
  selectedModel = '';
  modelFilter = '';

  constructor(private trainerService: TrainerService, private router: Router) {}

  get filteredModels(): string[] {
    const term = this.modelFilter.trim().toLowerCase();
    if (!term) {
      return this.models;
    }
    return this.models.filter((m) => m.toLowerCase().includes(term));
  }

  onPredictClick(): void {
    this.modelsLoading = true;
    this.modelsError = '';
    this.models = [];
    this.selectedModel = '';
    this.modelFilter = '';

    this.trainerService.listModels().subscribe({
      next: (res) => {
        this.models = res.models ?? [];
        this.modelsLoading = false;
      },
      error: (err) => {
        const detail = (err?.error as { detail?: string })?.detail;
        this.modelsError = detail ?? 'Erreur lors du chargement des modèles.';
        this.modelsLoading = false;
      }
    });
  }

  onSelectModel(model: string): void {
    this.selectedModel = model;
    this.router.navigate(['/predict', model]);
  }

  onTrainClick(): void {
    this.router.navigate(['/']);
  }

  onConfirmSelection(): void {
    if (this.selectedModel) {
      this.router.navigate(['/predict', this.selectedModel]);
    }
  }
}
