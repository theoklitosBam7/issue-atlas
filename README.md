# Issue Atlas

Issue Atlas charts the open issues of any public GitHub repository and helps you plan them into Now, Next, and Later lanes. Enter a repository as `owner/name` or as a GitHub URL. The app opens the last repository again on the next visit.

- Drag issues between lanes. The plan is saved in the browser for each repository.
- Filter by priority, by text, or by a cell of the label × priority map, which shows the 12 most used labels.
- Read each issue as rendered Markdown, with an outline of its headings.
- Ask [Verdict Kit](https://www.npmjs.com/package/@theoklitosbam7/verdict-kit) to suggest a lane and an effort for each issue, to get a second opinion from two models, and to name the first work step.

Priority comes from labels such as `priority:high`, `Priority: P1`, `prio/low`, `high-priority`, `P0` to `P4`, `critical`, `urgent` or `blocker`. When an issue has several, the highest wins. Issues without one have the priority "unset", and auto-plan puts them in Later.

Issue Atlas also reads the `#123` references under an issue's dependency headings, such as "Dependencies", "Depends on", "Prerequisites" or "Blocked by". A referenced issue that is open and loaded is a blocker: the card says **Blocked by #123**, and auto-plan and bulk accept keep the issue out of Now. You can still move it yourself. References under "Related" headings never block, and neither does a sentence that says "Coordinate with #123", even under a dependency heading. The drawer lists both kinds and the issues that depend on the open one. When every open issue is loaded, a referenced issue that is not on the board is shown as closed, which can also mean a pull request. Otherwise its state is unknown.

The app finds open issues with the GitHub search API, which leaves out pull requests and reports the total. It loads the newest 100 issues, and **Load 100 more** adds the next page. GitHub search returns at most 1,000 results for one query.

## Verdict Kit triage

**Triage inbox** asks Verdict Kit about every issue in the inbox, and **Triage all** asks about every issue on the board. With a filter active, the button becomes **Triage N shown** and asks only about the issues you see. **Triage this issue** in the drawer asks about one issue. The menu in the triage panel picks the model, and the browser remembers the choice.

The questions live in a versioned template, [`templates/issue-atlas.triage.v1.json`](templates/issue-atlas.triage.v1.json). The API checks each issue against the template before it asks the model, and every result names the template version. To change the questions, add `issue-atlas.triage.v2.json` and raise the version in the API.

Verdict Kit's gate decides which lane suggestions are confident. A suggestion needs your review when its two most likely lanes are less than 30 percentage points apart, when the model returns no lane probabilities, or when the effort is large. A suggestion to move a blocked issue into Now also needs your review. Cards that need review say **Review**. **Accept N confident suggestions** moves only the confident ones, and **Move** on a card always works.

Results are saved in the browser for each repository, so a reload keeps them. **Forget suggestions** deletes them. The **Plan vs Verdict** list shows planned issues where Verdict picks another lane with a margin of at least 30 points, so you can look at them again or move them. It never suggests Now for a blocked issue.

The drawer has two more Verdict Kit tools:

- **Get a second opinion** asks `d3:4b` and `strands-decider:2b` the triage questions at the same time, through the consensus profile [`config/routing/issue-atlas.triage.consensus.v1.json`](config/routing/issue-atlas.triage.consensus.v1.json). The models agree only when they give the same lane and the same effort. Otherwise the drawer shows each model's answer and marks the difference. The second opinion does not change the gate.
- **Ask for the first step** uses the bundled `engineering.task-route.cascade@1` profile. `strands-decider:2b` answers first, an uncertain answer goes to `d3:4b`, and the drawer says "No reliable answer" when both stay uncertain.

## Screenshots

After **Triage all**, each card shows Verdict Kit's lane and effort. Two suggestions pass the gate, and 16 need review because the lanes are close, the work is large, or the issue is blocked. #198 says **Blocked by #176**, because #176 is still open.

![Board with Verdict Kit suggestions and review badges](docs/screenshots/triage.png)

The drawer shows the issue as Markdown, the issues it depends on, the lane probabilities, the gate's reason for review, the second opinion and the first step. Here #196 depends on #193, which is still open, so its Now suggestion needs review. The two models also disagree on the lane.

![Issue drawer with a blocker, lane probabilities, a second opinion and the first step](docs/screenshots/drawer.png)

The plan after accepting the confident suggestions and auto-planning the rest by priority labels. Auto-plan kept #196 and #198 in the inbox, because their blockers #193 and #176 are still open, and the notice at the top says so. #193 was then moved to Next by hand, and **Plan vs Verdict** lists it because Verdict clearly picks Now.

![Planned board with blocked issues in the inbox and the Plan vs Verdict list](docs/screenshots/plan.png)

The app works with any labels. This is `go-gitea/gitea`, which uses `type/` and `topic/` labels and no priority labels. It has 1,937 open issues, and 200 of them are loaded.

![Board for go-gitea/gitea](docs/screenshots/other-repo.png)

The start screen asks for a repository.

![Start screen](docs/screenshots/start.png)

## Run it

Verdict Kit reads environment variables and local files, so it runs in a small Node API (`server/verdict-api.mts`). The Angular dev server sends `/api` requests to it.

```bash
pnpm install
cp .env.example .env    # Ollama with d3:4b and strands-decider:2b
pnpm run api            # http://127.0.0.1:3333
pnpm start              # http://localhost:4200
```

The board works without the API. The app then asks GitHub directly without a token, and the Verdict Kit panel shows the decision model as offline.

The API loads the template from `templates/` and the consensus profile from `config/routing/`. To use other folders, set `DECISION_TEMPLATE_DIR` or `DECISION_ROUTING_DIR`. The API stops at startup when the template or the profile is missing. `OLLAMA_ALLOWED_MODELS` must list both models, because the model menu, the second opinion and the first-step cascade use them. `DECISION_CACHE_TTL_MS` lets Verdict Kit reuse a triage result for up to 5 minutes, so a repeated triage answers at once.

### GitHub token

Without a token, GitHub allows 10 searches per minute. Set `GITHUB_TOKEN` in `.env` and restart the API to get 30 searches per minute and to read private repositories that the token can see. A fine-grained token with read-only access to issues is enough. Only the Node API uses the token; the browser never receives it. The stats bar says whether the issues were read with a token.

## API

| Route                              | Call                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| `GET /api/github/issues`           | GitHub search, with `repo` and `page` (1 to 10)                                          |
| `GET /api/verdict/status`          | `engine.providers()`                                                                     |
| `POST /api/verdict/triage`         | `engine.validate()` and `engine.run()` with `issue-atlas.triage@1`, then `engine.gate()` |
| `POST /api/verdict/second-opinion` | `engine.consensus()` with `issue-atlas.triage.consensus@1`                               |
| `POST /api/verdict/first-step`     | `engine.cascade()` with `engineering.task-route.cascade@1`                               |

`POST /api/verdict/triage` takes up to 20 issues and an optional `model`. Verdict Kit checks the model against `OLLAMA_ALLOWED_MODELS`. The API returns choice probabilities only when the provider returns them.

## Checks

```bash
pnpm test --watch=false
pnpm run typecheck:api
pnpm run build
```
