import {
  CdkDrag,
  CdkDragDrop,
  CdkDragPlaceholder,
  CdkDropList,
  CdkDropListGroup,
} from '@angular/cdk/drag-drop';
import { DecimalPipe, PercentPipe } from '@angular/common';
import { Component, ElementRef, inject, viewChild } from '@angular/core';
import { IssueCard } from './issue-card';
import { IssueDrawer } from './issue-drawer';
import { IssueStore } from './issue-store';
import { LabelMap } from './label-map';
import { Issue, LANE_DETAILS, Lane, PRIORITY_NAMES, Priority } from './models';
import { VerdictStore } from './verdict-store';

@Component({
  selector: 'app-root',
  imports: [
    DecimalPipe,
    PercentPipe,
    CdkDropListGroup,
    CdkDropList,
    CdkDrag,
    CdkDragPlaceholder,
    IssueCard,
    LabelMap,
    IssueDrawer,
  ],
  templateUrl: './app.html',
  host: { '(document:keydown)': 'onKeydown($event)' },
})
export class App {
  protected readonly store = inject(IssueStore);
  protected readonly verdict = inject(VerdictStore);
  protected readonly lanes = LANE_DETAILS;
  protected readonly priorityNames = PRIORITY_NAMES;
  private readonly searchInput = viewChild.required<ElementRef<HTMLInputElement>>('search');

  constructor() {
    this.store.restoreLastRepo();
    void this.verdict.checkStatus();
  }

  protected triageInbox(): void {
    void this.verdict.triage(this.store.lanes().inbox);
  }

  /** Triages the issues that the board shows in every lane, so filters choose the issues. */
  protected triageShown(): void {
    void this.verdict.triage(this.store.visible());
  }

  protected chooseModel(event: Event): void {
    this.verdict.chooseModel((event.target as HTMLSelectElement).value);
  }

  protected loadRepo(event: Event, repo: string): void {
    event.preventDefault();
    void this.store.load(repo);
  }

  protected togglePriority(priority: Priority): void {
    this.store.priorityFilter.update((current) => (current === priority ? null : priority));
  }

  protected drop(event: CdkDragDrop<Lane, Lane, Issue>): void {
    const lane = event.container.data;
    const dragged = event.item.data.number;
    // currentIndex is the final position, so the issue now at that index of the
    // lane without the dragged issue is the one the dragged issue goes before.
    const others = this.store.lanes()[lane].filter((issue) => issue.number !== dragged);
    this.store.move(dragged, lane, others[event.currentIndex]?.number ?? null);
  }

  protected onKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    const typing = target?.matches('input, textarea, select, [contenteditable]') ?? false;
    if (event.key === 'Escape' && this.store.selectedNumber() !== null) {
      this.store.select(null);
    } else if (event.key === '/' && !typing) {
      event.preventDefault();
      this.searchInput().nativeElement.focus();
    }
  }
}
