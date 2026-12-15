# Issue Atlas

Issue Atlas charts the open issues of any public GitHub repository and helps you plan them into Now, Next, and Later lanes. Enter a repository as `owner/name` or as a GitHub URL. The app opens the last repository again on the next visit.

- Drag issues between lanes. The plan is saved in the browser for each repository.
- Filter by priority, by text, or by a cell of the label × priority map, which shows the 12 most used labels.
- Read each issue as rendered Markdown, with an outline of its headings.
- Ask [Verdict Kit](https://www.npmjs.com/package/@theoklitosbam7/verdict-kit) to suggest a lane and an effort for each issue, and the first work step for one issue.

Verdict Kit's gate decides which lane suggestions are confident. A suggestion needs your review when its two most likely lanes are less than 30 percentage points apart, when the model returns no lane probabilities, or when the effort is large. **Accept confident suggestions** moves only the others; **Move** on a card always works. The first step comes from the `engineering.task-route.cascade@1` profile: `strands-decider:2b` answers first, an uncertain answer goes to `d3:4b`, and the drawer says "No reliable answer" when both stay uncertain.

Priority comes from labels such as `priority:high`, `Priority: P1`, `prio/low`, `high-priority`, `P0` to `P4`, `critical`, `urgent` or `blocker`. When an issue has several, the highest wins. Issues without one have the priority "unset", and auto-plan puts them in Later.

The app finds open issues with the GitHub search API, which leaves out pull requests and reports the total. It loads the newest 100 issues, and **Load 100 more** adds the next page. GitHub search returns at most 1,000 results for one query.

## Screenshots

Verdict Kit suggests a lane and an effort for each issue in the inbox. **Move** applies one suggestion.

![Board with Verdict Kit suggestions on the inbox cards](docs/screenshots/triage.png)

The drawer shows the issue as Markdown, the lane probabilities from the model, and the first work step from the `engineering.task-route@1` template.

![Issue drawer with lane probabilities and the first step](docs/screenshots/drawer.png)

After **Accept 19 suggestions**, every issue has a lane. Cards show where Verdict Kit agrees with the plan.

![Board with all issues planned](docs/screenshots/plan.png)

The app works with any labels. This is `go-gitea/gitea`, which uses `type/` and `issue/` labels and no priority labels. It has 1,939 open issues, and 200 of them are loaded.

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

### GitHub token

Without a token, GitHub allows 10 searches per minute. Set `GITHUB_TOKEN` in `.env` and restart the API to get 30 searches per minute and to read private repositories that the token can see. A fine-grained token with read-only access to issues is enough. Only the Node API uses the token; the browser never receives it. The stats bar says whether the issues were read with a token.

## API

| Route                          | Call                                                                     |
| ------------------------------ | ------------------------------------------------------------------------ |
| `GET /api/github/issues`       | GitHub search, with `repo` and `page` (1 to 10)                          |
| `GET /api/verdict/status`      | `engine.providers()`                                                     |
| `POST /api/verdict/triage`     | `engine.batch()` for `lane` and `effort`, then `engine.gate()` per issue |
| `POST /api/verdict/first-step` | `engine.cascade()` with `engineering.task-route.cascade@1`               |

The API returns choice probabilities only when the provider returns them.

## Checks

```bash
pnpm test -- --watch=false
pnpm run typecheck:api
pnpm run build
```
