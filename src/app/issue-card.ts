import { PercentPipe } from '@angular/common';
import { Component, computed, input, output } from '@angular/core';
import { Issue, Lane, PRIORITY_NAMES } from './models';
import { Suggestion } from './verdict-store';

@Component({
  selector: 'app-issue-card',
  imports: [PercentPipe],
  template: `
    <div class="card-top">
      <span class="card-number">#{{ issue().number }}</span>
      @if (issue().kind; as kind) {
        <span class="card-kind">
          {{ kind }}
          @if (issue().scope; as scope) {
            <span class="card-scope">· {{ scope }}</span>
          }
        </span>
      }
      <span class="priority-dot" [title]="priorityName() + ' priority'"></span>
    </div>
    <button type="button" class="card-title" (click)="open.emit()">{{ issue().summary }}</button>
    @if (issue().tags.length > 0) {
      <div class="card-tags">
        @for (tag of issue().tags; track tag.name) {
          <span class="tag" [title]="tag.description || tag.name">
            <i [style.background]="'#' + tag.color" aria-hidden="true"></i>{{ tag.name }}
          </span>
        }
      </div>
    }
    <div class="card-meta">
      <span>{{ issue().minutes }} min read</span>
      <span>{{ issue().comments }} {{ issue().comments === 1 ? 'comment' : 'comments' }}</span>
    </div>
    @if (suggestion(); as s) {
      <div
        class="card-verdict"
        [attr.data-lane]="s.lane"
        [class.is-agreed]="agreed()"
        [class.is-review]="!agreed() && s.gate !== 'allow'"
      >
        <span class="verdict-glyph" aria-hidden="true">⚖</span>
        <span>
          @if (agreed()) {
            Verdict agrees
          } @else if (s.gate === 'allow') {
            Verdict: <strong>{{ s.lane }}</strong>
          } @else {
            Review: <strong>{{ s.lane }}</strong>?
          }
          @if (laneProbability(); as p) {
            <span class="verdict-p">{{ p | percent }}</span>
          }
          @if (s.effort) {
            · {{ s.effort }}
          }
        </span>
        @if (!agreed()) {
          <button
            type="button"
            class="verdict-accept"
            [attr.aria-label]="'Move to ' + s.lane"
            (click)="accept.emit()"
          >
            Move
          </button>
        }
      </div>
    }
    <ng-content />
  `,
  host: {
    class: 'card',
    '[class.is-selected]': 'selected()',
    '[attr.data-priority]': 'issue().priority',
  },
})
export class IssueCard {
  readonly issue = input.required<Issue>();
  readonly selected = input(false);
  readonly suggestion = input<Suggestion | null>(null);
  readonly lane = input<Lane>('inbox');
  readonly open = output<void>();
  readonly accept = output<void>();

  protected readonly priorityName = computed(() => PRIORITY_NAMES[this.issue().priority]);
  protected readonly agreed = computed(() => this.suggestion()?.lane === this.lane());
  protected readonly laneProbability = computed(() => {
    const suggestion = this.suggestion();
    return suggestion?.probabilities?.[suggestion.lane] ?? null;
  });
}
