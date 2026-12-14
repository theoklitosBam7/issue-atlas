import { Component, inject } from '@angular/core';
import { IssueStore } from './issue-store';
import { PRIORITY_NAMES } from './models';

@Component({
  selector: 'app-label-map',
  template: `
    @if (store.labelRows().length === 0) {
      <p class="panel-hint">No issue has a label.</p>
    } @else {
      <table class="label-map">
        <caption class="sr-only">
          Open issues by label and priority
        </caption>
        <thead>
          <tr>
            <th scope="col"><span class="sr-only">Label</span></th>
            @for (priority of store.usedPriorities(); track priority) {
              <th scope="col" [attr.data-priority]="priority">{{ names[priority] }}</th>
            }
          </tr>
        </thead>
        <tbody>
          @for (row of store.labelRows(); track row.label.name) {
            <tr>
              <th scope="row">
                <button
                  type="button"
                  class="label-name"
                  [title]="row.label.description || row.label.name"
                  [attr.aria-pressed]="store.labelFilter() === row.label.name"
                  (click)="store.toggleLabel(row.label.name)"
                >
                  <i [style.background]="'#' + row.label.color" aria-hidden="true"></i>
                  <span>{{ row.label.name }}</span>
                </button>
              </th>
              @for (priority of store.usedPriorities(); track priority) {
                <td>
                  <button
                    type="button"
                    class="heat"
                    [attr.data-priority]="priority"
                    [style.--heat]="row.counts[priority] / store.labelMax()"
                    [class.is-active]="
                      store.labelFilter() === row.label.name && store.priorityFilter() === priority
                    "
                    [disabled]="row.counts[priority] === 0"
                    [attr.aria-label]="
                      row.counts[priority] +
                      ' ' +
                      names[priority] +
                      ' priority in ' +
                      row.label.name
                    "
                    (click)="store.focusCell(row.label.name, priority)"
                  >
                    {{ row.counts[priority] || '' }}
                  </button>
                </td>
              }
            </tr>
          }
        </tbody>
      </table>
    }
  `,
})
export class LabelMap {
  protected readonly store = inject(IssueStore);
  protected readonly names = PRIORITY_NAMES;
}
