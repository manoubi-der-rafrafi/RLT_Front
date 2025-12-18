import { ComponentFixture, TestBed } from '@angular/core/testing';

import { RltTrainerComponent } from './rlt-trainer.component';

describe('RltTrainerComponent', () => {
  let component: RltTrainerComponent;
  let fixture: ComponentFixture<RltTrainerComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RltTrainerComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(RltTrainerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
