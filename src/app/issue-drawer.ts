import { DatePipe, DecimalPipe, NgTemplateOutlet, PercentPipe } from '@angular/common';
import { Component, ElementRef, computed, inject, viewChild } from '@angular/core';
import { marked } from 'marked';
import { IssueStore } from './issue-store';
import { LANE_DETAILS, LANE_FOR_PRIORITY, PLANNED_LANES, PRIORITY_NAMES, outline } from './models';
import { ReferenceState, openBlockers } from './relations';
import {
  MIN_MARGIN,
  OpinionMember,
  READINESS,
  READINESS_NAMES,
  Readiness,
  SecondOpinion,
  Suggestion,
  VerdictStore,
  isConfident,
} from './verdict-store';

@Component({
  selector: 'app-issue-drawer',
  imports: [DatePipe, DecimalPipe, NgTemplateOutlet, PercentPipe],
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

        @if (relations(); as relations) {
          <section class="drawer-relations" aria-label="Relations">
            @if (blockers().length > 0) {
              <p class="relations-blocked">
                Blocked: auto-plan and bulk accept keep this issue out of Now. You can still move it
                yourself.
              </p>
            }
            @if (relations.dependsOn.length > 0) {
              <div class="verdict-row">
                <span class="verdict-key">Depends on</span>
                @for (reference of relations.dependsOn; track reference.number) {
                  <ng-container
                    [ngTemplateOutlet]="referenceChip"
                    [ngTemplateOutletContext]="{ $implicit: reference }"
                  />
                }
              </div>
            }
            @if (relations.neededBy.length > 0) {
              <div class="verdict-row">
                <span class="verdict-key">Needed by</span>
                @for (number of relations.neededBy; track number) {
                  <button type="button" class="reference" (click)="store.select(number)">
                    #{{ number }}
                  </button>
                }
              </div>
            }
            @if (relations.related.length > 0) {
              <div class="verdict-row">
                <span class="verdict-key">Related</span>
                @for (reference of relations.related; track reference.number) {
                  <ng-container
                    [ngTemplateOutlet]="referenceChip"
                    [ngTemplateOutletContext]="{ $implicit: reference }"
                  />
                }
              </div>
            }
          </section>
        }

        <ng-template #referenceChip let-reference>
          @if (reference.state === 'open') {
            <button type="button" class="reference" (click)="store.select(reference.number)">
              #{{ reference.number }}
            </button>
          } @else {
            <span
              class="reference"
              [attr.data-state]="reference.state"
              [title]="stateHint(reference.state)"
            >
              #{{ reference.number }} {{ reference.state === 'closed' ? 'closed' : 'not loaded' }}
            </span>
          }
        </ng-template>

        <section class="drawer-verdict" aria-label="Verdict Kit">
          <h3><span aria-hidden="true">⚖</span> Verdict Kit</h3>
          @if (verdict.suggestions().get(issue.number); as s) {
            <div class="verdict-row">
              <span class="verdict-key">Suggested lane</span>
              <strong>{{ s.lane }}</strong>
              @if (s.readiness) {
                <span class="verdict-key">Readiness</span>
                <strong>{{ readinessNames[s.readiness] }}</strong>
              }
              @if (s.effort) {
                <span class="verdict-key">Effort</span>
                <strong>{{ s.effort }}</strong>
              }
            </div>
            @if (s.readiness) {
              <p class="verdict-reason">{{ laneReason(s.readiness) }}</p>
            }
            @if (s.probabilities; as probabilities) {
              <div class="verdict-bars" [class.is-readiness]="s.readiness !== null">
                @if (s.readiness) {
                  @for (entry of readinessOrder; track entry) {
                    <div class="verdict-bar" [attr.data-readiness]="entry">
                      <span>{{ readinessNames[entry] }}</span>
                      <span class="verdict-track">
                        <span [style.width.%]="(probabilities[entry] ?? 0) * 100"></span>
                      </span>
                      <span class="verdict-p">{{ probabilities[entry] ?? 0 | percent }}</span>
                    </div>
                  }
                } @else {
                  @for (entry of laneOrder; track entry) {
                    <div class="verdict-bar" [attr.data-lane]="entry">
                      <span>{{ entry }}</span>
                      <span class="verdict-track">
                        <span [style.width.%]="(probabilities[entry] ?? 0) * 100"></span>
                      </span>
                      <span class="verdict-p">{{ probabilities[entry] ?? 0 | percent }}</span>
                    </div>
                  }
                }
              </div>
            }
            <p class="verdict-gate" [attr.data-gate]="confident(s) ? 'allow' : 'review'">
              @if (confident(s)) {
                Confident: the gate allows bulk accept.
              } @else {
                Needs review:
                @if (s.margin === null) {
                  the model returned no probabilities.
                } @else if (s.margin < minMargin) {
                  the top two answers are only {{ s.margin | percent }} apart (below
                  {{ minMargin | percent }}).
                }
                @if (s.effort === 'large') {
                  The work is large.
                }
                @if (s.lane === 'now' && blockers().length > 0) {
                  It is blocked by {{ blockerList() }}, so it does not go into Now in bulk.
                }
              }
            </p>
            <p class="verdict-source">
              @if (s.template) {
                {{ s.template }} ·
              }
              {{ s.model }}
            </p>
          } @else {
            <p class="verdict-empty">No lane suggestion yet.</p>
          }
          <div>
            <button
              type="button"
              class="button"
              [disabled]="verdict.status() !== 'ready' || verdict.running()"
              (click)="verdict.triage([issue])"
            >
              @if (verdict.running()) {
                Triaging…
              } @else if (verdict.suggestions().has(issue.number)) {
                Triage again
              } @else {
                Triage this issue
              }
            </button>
          </div>

          <div class="verdict-row">
            <span class="verdict-key">Second opinion</span>
            @if (verdict.opinions().get(issue.number); as opinion) {
              @switch (opinion.status) {
                @case ('agreed') {
                  <strong class="opinion-agreed">Both models agree</strong>
                }
                @case ('disagreed') {
                  <strong class="verdict-abstained">The models disagree</strong>
                }
                @default {
                  <strong class="verdict-abstained">Too few models answered</strong>
                }
              }
              <span class="verdict-source">{{ opinion.consensus }}</span>
            } @else {
              <button
                type="button"
                class="button"
                [disabled]="verdict.status() !== 'ready' || verdict.opinionLoading() !== null"
                (click)="verdict.secondOpinion(issue)"
              >
                {{
                  verdict.opinionLoading() === issue.number
                    ? 'Asking two models…'
                    : 'Get a second opinion'
                }}
              </button>
            }
          </div>
          @if (verdict.opinions().get(issue.number); as opinion) {
            <ul class="opinion-members" aria-label="Answers of each model">
              @for (member of opinion.members; track member.model) {
                <li>
                  <span class="opinion-model">{{ member.model }}</span>
                  @if (member.outcome === 'ok') {
                    <span
                      class="lane-chip"
                      [class.is-different]="differs(opinion, answerOf)"
                      [attr.data-lane]="member.lane"
                      [attr.data-readiness]="member.readiness"
                      >{{ answerOf(member) }}</span
                    >
                    <span class="opinion-effort" [class.is-different]="differs(opinion, effortOf)">
                      {{ member.effort }}
                    </span>
                  } @else {
                    <span class="verdict-abstained opinion-missing"
                      >no answer ({{ member.outcome }})</span
                    >
                  }
                </li>
              }
            </ul>
          }

          <div class="verdict-row">
            <span class="verdict-key">First step</span>
            @if (verdict.steps().get(issue.number); as step) {
              @if (step.step; as name) {
                <strong>{{ name }}</strong>
                @if (step.probability !== null) {
                  <span class="verdict-p">{{ step.probability | percent }}</span>
                }
              } @else {
                <strong class="verdict-abstained">No reliable answer, decide yourself</strong>
              }
              <span class="verdict-source">{{ step.cascade }}</span>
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
          @if (verdict.steps().get(issue.number); as step) {
            <ol class="cascade-stages" aria-label="Cascade stages">
              @for (stage of step.stages; track stage.model) {
                <li [attr.data-outcome]="stage.outcome">
                  {{ stage.model }} · {{ stage.outcome }}
                  @if (stage.margin !== null) {
                    <span class="verdict-p">margin {{ stage.margin | number: '1.2-2' }}</span>
                  }
                </li>
              }
            </ol>
          }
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
  protected readonly readinessOrder = READINESS;
  protected readonly readinessNames = READINESS_NAMES;
  protected readonly minMargin = MIN_MARGIN;
  private readonly content = viewChild<ElementRef<HTMLElement>>('content');

  protected readonly html = computed(() => {
    const issue = this.store.selectedIssue();
    return issue
      ? marked.parse(issue.body || '_No description._', { async: false, gfm: true })
      : '';
  });

  protected readonly sections = computed(() => outline(this.store.selectedIssue()?.body ?? ''));

  protected stateHint(state: ReferenceState): string {
    return state === 'closed'
      ? 'Not an open issue: it is closed, or it is a pull request.'
      : 'Not among the loaded issues. Load more issues to know its state.';
  }

  /** The selected issue's relations, or null when it has none. */
  protected readonly relations = computed(() => {
    const number = this.store.selectedNumber();
    const relations = number === null ? undefined : this.store.relations().get(number);
    if (
      relations === undefined ||
      relations.dependsOn.length + relations.related.length + relations.neededBy.length === 0
    ) {
      return null;
    }
    return relations;
  });

  protected readonly blockers = computed(() => openBlockers(this.relations() ?? undefined));
  protected readonly blockerList = computed(() =>
    this.blockers()
      .map((number) => `#${number}`)
      .join(', '),
  );

  protected confident(suggestion: Suggestion): boolean {
    return isConfident(suggestion, this.blockers());
  }

  /** Why the lane rule picked the suggested lane for this readiness answer. */
  protected laneReason(readiness: Readiness): string {
    const issue = this.store.selectedIssue();
    if (issue === null) {
      return '';
    }
    if (this.blockers().length > 0) {
      return `Later, because ${this.blockerList()} must finish first.`;
    }
    if (readiness === 'waits') {
      return 'Later, because the model says it waits on other work.';
    }
    const priority = PRIORITY_NAMES[issue.priority];
    if (readiness === 'needs_design' && LANE_FOR_PRIORITY[issue.priority] === 'now') {
      return `Next: ${priority} priority, but it needs a design or decision first.`;
    }
    return `${LANE_FOR_PRIORITY[issue.priority]} from its ${priority} priority.`;
  }

  // A member's answer: readiness, or the lane in a second opinion saved with template v1.
  protected readonly answerOf = (member: OpinionMember) =>
    member.readiness ? READINESS_NAMES[member.readiness as Readiness] : (member.lane ?? null);
  protected readonly effortOf = (member: OpinionMember) => member.effort;

  /** True when the models that answered gave different values for this question. */
  protected differs(
    opinion: SecondOpinion,
    value: (member: OpinionMember) => string | null,
  ): boolean {
    const answered = opinion.members.filter((member) => member.outcome === 'ok');
    return new Set(answered.map(value)).size > 1;
  }

  protected jumpTo(index: number): void {
    const headings = this.content()?.nativeElement.querySelectorAll('h1, h2, h3');
    headings?.[index]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}
