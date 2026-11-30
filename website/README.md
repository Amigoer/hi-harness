# hi harness website

The landing page is maintained in `index.html` with English and Simplified Chinese text in `copy.json`. The walkthrough uses bilingual copy in `demo.json` and a browser event sequence in `assets/demo.js`. The illustrations, font and styles are in `assets/`. The homepage and docs share the product mark in `assets/brand.png`. Demo avatars and desktop companion illustrations use the poster, working and waiting frames from the [default companion](../plugins/pets/xiaohai/pet.json). The Inter font license is included in the stylesheet. The header controls in `controls/` are shared with both editions of the [documentation](../docs/README.md).

## Interactive walkthrough

The visitor opens **Friday pilot**, a goal conversation with Xiaohai. **Start demo** plays the day in under a minute of playback. **Pause** and **Next event** let visitors inspect an incoming source at their own pace. Playback waits for their decision.

| Demo time | Incoming event                                                                                                          | What the visitor can do                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 09:05     | Meeting notes ask for 12 pilot participants and device checks. Xiaohai starts a shortlist.                              | Open the source from the reply or inspect the saved preference to use mock data.                                |
| 09:12     | A routine title edit arrives. The agent saves it for the recap.                                                         | Find the original edit and the reason it stayed out of the conversation in **Activity**.                        |
| 09:20     | Eight device checks pass and four are missing. Xiaohai asks for a decision.                                             | Draft eight invitations or wait for all twelve. Read the acknowledgement in the goal conversation.              |
| 16:00     | A one-time schedule fires. The recap includes the visitor’s decision, the four outstanding checks and the routine edit. | Open **Schedules** to inspect the time, instruction, destination and result. Follow the link back to the recap. |

Switch the runtime and model below the conversation. Each subsequent agent reply records the selection used for that turn. The desktop companion shows when a decision needs attention and can mute its alert for one simulated hour. **Start over** resets the walkthrough, including the clock and the event log. The demo runs entirely in the browser using sample sources, model choices and scripted responses.

## Preview or publish manually

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm site:build
python3 -m http.server 8080 --directory dist/site
```

Open [the English homepage](http://localhost:8080/), [中文首页](http://localhost:8080/zh/), [English docs](http://localhost:8080/docs/) or [中文文档](http://localhost:8080/docs/zh/). The language menu switches the current homepage or documentation article and keeps its section. The homepage and docs link to each other in the current language.

For a manual release, upload the contents of `dist/site/` as one static site at the web root. It includes the homepage, its assets and both documentation editions. Keep the server's connection details and credentials outside this repository.
