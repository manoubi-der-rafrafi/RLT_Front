import { Routes } from '@angular/router';
import { RltTrainerComponent } from './pages/rlt-trainer/rlt-trainer.component';
import { PredictComponent } from './pages/predict/predict.component';

export const routes: Routes = [
  { path: '', component: RltTrainerComponent },
  { path: 'predict/:model', component: PredictComponent }
];
