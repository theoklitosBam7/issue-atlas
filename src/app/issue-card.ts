import { PercentPipe } from '@angular/common';
import { Component, computed, input, output } from '@angular/core';
import { Issue, Lane, PRIORITY_NAMES } from './models';
import { Relations, openBlockers } from './relations';
import { READINESS_NAMES, Suggestion, isConfident } from './verdict-store';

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
    @if (blockers().length > 0) {
      <div class="card-blocked">
        <span aria-hidden="true">⊘</span>
        Blocked by
        @for (number of blockers(); track number) {
          <button
            type="button"
            class="reference"
            [attr.aria-label]="'Open blocker #' + number"
            (click)="openIssue.emit(number)"
          >
            #{{ number }}
          </button>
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
        [class.is-review]="!agreed() && !confident()"
      >
        <span class="verdict-glyph" aria-hidden="true">⚖</span>
        <span>
          @if (agreed()) {
            Verdict agrees
          } @else if (confident()) {
            Verdict: <strong>{{ s.lane }}</strong>
          } @else {
            Review: <strong>{{ s.lane }}</strong>?
          }
          @if (s.readiness) {
            · {{ readinessNames[s.readiness] }}
          }
          @if (answerProbability(); as p) {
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
  readonly relations = input<Relations | undefined>(undefined);
  readonly open = output<void>();
  readonly accept = output<void>();
  // Asks to open another issue, such as a blocker.
  readonly openIssue = output<number>();

  protected readonly priorityName = computed(() => PRIORITY_NAMES[this.issue().priority]);
  protected readonly blockers = computed(() => openBlockers(this.relations()));
  protected readonly agreed = computed(() => this.suggestion()?.lane === this.lane());
  protected readonly confident = computed(() => {
    const suggestion = this.suggestion();
    return suggestion !== null && isConfident(suggestion, this.blockers());
  });
  protected readonly readinessNames = READINESS_NAMES;
  // Probability of the model's answer: the readiness, or the lane for template v1 results.
  protected readonly answerProbability = computed(() => {
    const suggestion = this.suggestion();
    return suggestion?.probabilities?.[suggestion.readiness ?? suggestion.lane] ?? null;
  });
}
