import { DatePipe, PercentPipe } from '@angular/common';
import { Component, ElementRef, computed, inject, viewChild } from '@angular/core';
import { marked } from 'marked';
import { IssueStore } from './issue-store';
import { LANE_DETAILS, PLANNED_LANES, outline } from './models';
import { VerdictStore } from './verdict-store';

@Component({
  selector: 'app-issue-drawer',
  imports: [DatePipe, PercentPipe],
  template: `
    @if (store.selectedIssue(); as issue) {
      <div class="scrim" (click)="store.select(null)"></div>
      <aside class="drawer" role="dialog" aria-labelledby="drawer-title">
        <header class="drawer-head">
          <div class="drawer-kicker">
            <span>#{{ issue.number }}</span>
            @if (issue.kind) {
              <span>{{ issue.kind }}{{ issue.scope ? ' · ' + issue.scope : '' }}</span>
            }
            <span>opened by {{ issue.author }} on {{ issue.createdAt | date: 'mediumDate' }}</span>
          </div>
          <button
            type="button"
            class="drawer-close"
            aria-label="Close"
            (click)="store.select(null)"
          >
            ×
          </button>
          <h2 id="drawer-title">{{ issue.summary }}</h2>
          <div class="drawer-labels">
            @for (label of issue.labels; track label.name) {
              <span class="label" [title]="label.description">
                <i [style.background]="'#' + label.color"></i>{{ label.name }}
              </span>
            }
          </div>
          <div class="lane-switch" role="group" aria-label="Plan lane">
            @for (lane of lanes; track lane.id) {
              <button
                type="button"
                [attr.data-lane]="lane.id"
                [attr.aria-pressed]="store.laneOf(issue.number) === lane.id"
                (click)="store.setLane(issue.number, lane.id)"
              >
                {{ lane.title }}
              </button>
            }
          </div>
        </header>

        <section class="drawer-verdict" aria-label="Verdict Kit">
          <h3><span aria-hidden="true">⚖</span> Verdict Kit</h3>
          @if (verdict.suggestions().get(issue.number); as s) {
            <div class="verdict-row">
              <span class="verdict-key">Suggested lane</span>
              <strong>{{ s.lane }}</strong>
              @if (s.effort) {
                <span class="verdict-key">Effort</span>
                <strong>{{ s.effort }}</strong>
              }
            </div>
            @if (s.probabilities; as probabilities) {
              <div class="verdict-bars">
                @for (entry of laneOrder; track entry) {
                  <div class="verdict-bar" [attr.data-lane]="entry">
                    <span>{{ entry }}</span>
                    <span class="verdict-track">
                      <span [style.width.%]="(probabilities[entry] ?? 0) * 100"></span>
                    </span>
                    <span class="verdict-p">{{ probabilities[entry] ?? 0 | percent }}</span>
                  </div>
                }
              </div>
            }
            <p class="verdict-source">{{ s.model }}</p>
          } @else {
            <p class="verdict-empty">No lane suggestion yet. Use Triage in the sidebar.</p>
          }

          <div class="verdict-row">
            <span class="verdict-key">First step</span>
            @if (verdict.steps().get(issue.number); as step) {
              <strong>{{ step.step }}</strong>
              @if (step.probability !== null) {
                <span class="verdict-p">{{ step.probability | percent }}</span>
              }
              <span class="verdict-source">{{ step.template }} · {{ step.model }}</span>
            } @else {
              <button
                type="button"
                class="button"
                [disabled]="verdict.status() !== 'ready' || verdict.stepLoading() !== null"
                (click)="verdict.firstStep(issue)"
              >
                {{ verdict.stepLoading() === issue.number ? 'Asking…' : 'Ask for the first step' }}
              </button>
            }
          </div>
        </section>

        <div class="drawer-scroll">
          @if (sections().length > 0) {
            <nav class="outline" aria-label="Outline">
              <h3>Outline</h3>
              @for (section of sections(); track $index) {
                <button
                  type="button"
                  [style.padding-left.px]="(section.level - 1) * 12 + 8"
                  (click)="jumpTo($index)"
                >
                  {{ section.text }}
                </button>
              }
            </nav>
          }
          <article #content class="markdown" [innerHTML]="html()"></article>
        </div>

        <footer class="drawer-foot">
          <span>{{ issue.words }} words · {{ issue.minutes }} min read</span>
          <a [href]="issue.url" target="_blank" rel="noopener">Open on GitHub ↗</a>
        </footer>
      </aside>
    }
  `,
})
export class IssueDrawer {
  protected readonly store = inject(IssueStore);
  protected readonly verdict = inject(VerdictStore);
  protected readonly lanes = LANE_DETAILS;
  protected readonly laneOrder = PLANNED_LANES;
  private readonly content = viewChild<ElementRef<HTMLElement>>('content');

  protected readonly html = computed(() => {
    const issue = this.store.selectedIssue();
    return issue
      ? marked.parse(issue.body || '_No description._', { async: false, gfm: true })
      : '';
  });

  protected readonly sections = computed(() => outline(this.store.selectedIssue()?.body ?? ''));

  protected jumpTo(index: number): void {
    const headings = this.content()?.nativeElement.querySelectorAll('h1, h2, h3');
    headings?.[index]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}
