# Where Code Goes: the Layers of the Client and the Agent

Look here before you change a page of the client, or a layered task of the agent. No need to read it all: search for the word, and read that row. Read `AGENTS.md` first, which begins where this page goes on.

The agent side is built in layers, next to the existing code: a feature is a package with its layers, recognition, data and records inside; what is of use to any of them is in `agent/layers/` and `agent/shared/`, for every task of the agent, in one of these packages or not. Look up before writing: where a new file goes, and which word to use. What each layer has to keep to is in the [Cooking Framework](cooking-framework.md#architecture).

## Where a new file goes

By what it is about, not by who needs it first, and not by how many need it now. Ask from the top down; the first yes decides.

When a second place comes to need something of the first one's own, whoever needs it there moves it to where this list says: first a pull request that does only that, then the one that uses it. Do not import it from the other package or page, and do not copy it.

A new feature often does several things at once. Take it apart into these four first, and look up each of them by itself:

| First ask | Who | Example: which shops sell this piece, leave out what I own, say how many I can make, and one click puts it on the wishlist |
| --- | --- | --- |
| Who fetches? It takes a task, the network, or what was saved, to know | A task in `flows/`, the network in `services/`, what was saved in the file of that record. It says whose it is and from when; what could not be fetched is not nothing | Who sells it on the network: `services/aggregatorService.ts`. What I own: `records/marks/useHandbookMarks.ts`; what is in the backpack: `records/inventory/backpackStore.ts` |
| Who decides? Everything is at hand: which ones, whether it is enough, whether it counts | By what the thing is like alone in `catalog/`, by the player's things in a file of `records/` that only calculates. Whoever asks hands it all it needs | What it is made of: `catalog/furnitureCatalog.ts`. How many can be made, and that nobody can say: `records/crafts/craftsFromStock.ts` |
| Who may change it? Whose is it, and what if it was not saved | The file of that record; everybody else only says what to change | On the list and off it: `change` in `records/wishlist/wishlistStore.ts` |
| Who shows it? | What is the same on every page in `components/items/`, how this page is laid out in `features/`. It shows the answer and does not work it out again | The "want" button: `components/items/WishButton.tsx`. How the list is laid out: `features/furniture-clothing/` |

Then put them together. What takes two modules or more and changes what is kept for the player is put together in `flows/`, a file for each thing, however many pages use it. What changes nothing and only gives an answer is worked out by the module whose matter it is, even while a single page asks for it; the page hands it the facts and shows the answer.

What takes facts from several modules to decide is decided once, in one function: of the flow that gets it done, or of the module whose matter it is. The other modules hand over their facts and take nothing off for it beforehand. That doing it twice does no harm is seen to by the module that writes.

The pages of cooking, the handbooks, furniture and outfits, neighbors and starsea, in `client/src/`:

| Ask | Folder | Examples |
| --- | --- | --- |
| Does it have nothing to do with the game or the player's records, so that another program could use it? | a control goes to `components/ui/`, a React hook to `hooks/`, what talks to the host to `services/`, anything else to `utils/` | a dialog, a debounce, a percentage |
| Is it about something of the game, and would anybody else who plays get the same answer: what there is, what it is like, how to pick from it by a condition? | `catalog/`, which has no React and no state | the recipes, how to mix hair dye, what a neighbor likes |
| Is it one thing to get done: a task in the game, or something that takes two modules or more and changes what is kept for the player? | `flows/`, a file for each such thing, however many pages use it | scanning the backpack, syncing the album, marking the handbooks whenever the backpack was read |
| Is it how something of the player's own (what they have, have done and want) is kept, read and changed, or what can be worked out from it, also when it comes in as an argument? | `records/` | the backpack, the collection marks, what to give to whom today |
| Is it the same whichever task is run: how it starts, stops and ends, how its report is read, how a page goes on with it after a reload? | `runs/` | how a scan is run, how a task that writes a report is run |
| Does it take a look at the network to answer it? | `services/` | searching who sells something |
| Is it how a thing is shown, or what can be done with it, whatever page it stands on? | `components/items/` | the icon with the count, the "want" button, the small card behind a name |
| Is what is left a page's own: which tabs it has, and how its list with the cards, its details and its panels are laid out? | the folder of that page in `features/` | the list of recipes, the panel with the gift suggestions |

A folder in `records/` is a module, and each file stands in that of what it is about, never right in `records/`; what is nobody's yet becomes a module of its own. `flows/` is asked about before `records/` and `runs/`, because by one half of it such a thing always looks like that half's own: scanning the backpack runs a task, and it fills the record of the backpack as well.

Filters and calculations go by the same questions, even if only one page uses them. A condition on what a thing is like stands in `catalog/`, such as `filterRecipes` in `catalog/recipes.ts`; one on what the player has learned, or has the ingredients for, stands in `records/`, such as `records/recipeStatus/recipeStatus.ts`. It is the same when it also takes what a task found or a search on the network: the search is in `services/`, what is worked out from it in `records/`, such as `records/wishlist/wishShops.ts`. When you cannot tell `components/items/` from a page's own, put it into the page; whoever needs it on a second page moves it down.

From outside a module of `records/` is used by its two openings alone: `index.ts`, which works something out of what it is given and has the types, and `store.ts`, which reads and saves, so that whoever imports it is seen to touch what is kept. `runs/` is one module, with `index.ts` alone. Modules use each other one way only, and not by way of a third either. An opening that writes says three things of itself: what it changes to, what a second call does, and what is left when it fails. What its name tells already is not written down. A change starts from what is saved at that moment and says what to make of it. All that a page holds is never saved back: it may not have heard yet of what another page has just changed, and would write over it.

The way goes from what is worked out down to what only says what is so. `ingredientGroups`, `inventory`, `marks`, `neighbors` and `wishlist` ask one another at most, so every other module can ask them, and whoever wants one fact gets no more than that. What takes several of them is worked out in a module above: `records/neighbors` says what was found out about a neighbor and who got a gift today; what to give takes the backpack and the dishes as well, so it is `records/giftPlan`. `cooking` is not among them, because it also works out what the stock is enough for.

In `records/` only the files whose names end in `Store` or `Record`, and those that begin with `use`, read and save. All the others calculate: whoever asks hands them what they need, and they do not look up which account it is now, or what is in the backpack now. So a question has the same answer on every page, and a test of it needs no stand-in for the host.

The pages of crops and flowers are still in `components/`; what the handbooks show of them is in `catalog/` already.

The agent, in `agent/`:

| Ask | Folder | Examples |
| --- | --- | --- |
| Is it a task that has to walk, hold a key down, eat, or run in the background? | `action/`. A layered task cannot do these yet; they move once L1 can | chopping trees, fishing, traveling |
| Take every name of the game out: does it still make sense? How to look, to click or to turn the pages of a list, how a task starts, reports and ends. | `layers/` | aiming again, going through a whole list, the report of a task |
| Is it about the items themselves, the player's account, or a picture that shows in more than one place, and so the same in every place of the game? | `shared/`, a module for each | which thing a name means, the current account, the skip badge, the backpack panel |
| Is it about one place of the game: what can be seen and done there, and what one has to know for it? | the package of that place, a new one if there is none | the stove `cooking/`, the backpack `backpack/`, the collection album `album/`, the crafting table `crafting/`, the neighbors' profiles `neighbors/`. The smallest is `neighbors/`, to start a new one from |

The first question is about what can be done at all: a layered task acts through L1 alone, and L1 has none of these four yet. A task in `action/` may use what is ready-made in `layers/` and `shared/` all the same, only not the layers of a place.

The next two come before the place because any ability can be called one's own feature's: how a task reports and which thing a name means both used to live in the feature that needed them first, out of reach for any other. What is none of these, such as starting and closing the game, goes to `action/`, too.

The last three go one way only: the package of a place uses `shared/`, and `shared/` uses `layers/`, never back. `layers/` does not know this game, and `shared/` knows none of its places. What one of them has to know from above, it takes as an argument.

Inside the package of a feature:

| Ask | Folder | Examples |
| --- | --- | --- |
| Is it data, a record, or only what a picture shows, so that a picture alone answers it, whatever the game is doing now? | beside the layers | `cooking/catalog.py`, `cooking/record.py`, `cooking/vision/`, `backpack/names.py` |
| Does it take a look at the game as it is now, or is it one action aimed at what is seen? | `l2/` | which page is open now, clicking a card |
| Is it an operation of several steps? | `l3/` | swapping the ingredient of a slot |
| Does it decide what to do, when to stop, what to report and what to record? | `l4/` | the task that scans the backpack |
| Does it only register the task and put the parts together? | `wiring/` | |

If you have never met these layers, think from the bottom up. L1 is the eyes and the hands: it takes a picture, reads a line, clicks, waits, and does not know what the game is showing. L2 knows one screen: what is on it, and how to do one thing there. L3 joins a few steps into one piece of work, such as going through a whole list, or filling the slots of a dish. L4 is a task the player starts: what to do, when to stop, what to record and report. A layer uses only itself and the one below, so a test of it needs a stand-in for that one alone. A small feature has all four as well, if only with a few lines in one of them: who may use whom does not depend on what else is in the package, so a second task leaves the first one as it is. `wiring` is the outside: it registers the task and puts the four together.

`cooking/vision/` and `cooking/stove/l2/` both know the cooking screens. `cooking/vision/` looks at the one picture it is given and says what is on it, so a screenshot is enough to test it, and the resident assist and the older tasks can use it too. `cooking/stove/l2/` looks at the game through L1, knows whether its picture still holds, clicks what it sees there, and serves cooking's L3 alone. A small feature need not split the two: a few lines that read a picture stand in the same `l2` module as the action that goes by them. Only a module in `l2` that never goes through L1 is in the wrong place.

The two sides are cut differently because they are asked different things. The agent is cut by the places of the game first, each of them a feature, and by layer inside: the screens, steps and tasks of a place are used there only, so changing or deleting it stays in one folder. The client is cut by layer first, and by page inside: several pages show the same things and ask about the same records, and there may be only one answer. So the catalog, the records and the display of things stand below the pages, and only what is a page's own is cut by page.

Does something that is recorded for the player stay on this device, or does the host keep it for each account? It is kept where the thing is that it adds to: a cooking plan stays on this device, and so does what is added to it; the record of the neighbors is with the host, and so is anything else about them. Something new of its own stays on this device, unless each account needs its own or another device has to show the same one.

What the host keeps for each account is in `client/src-tauri/crates/maapetit-account/src/`, a module for each record. Data that more than one language reads goes to `resource/data/`, and cases that more than one follows to `tests/fixtures/`.

When a file is in the wrong folder, `client/tests/layers.test.ts` and `tests/test_layers.py` say what is wrong and what to do instead, but they can tell only a few kinds. Among the files that lie directly in `components/`, `hooks/`, `services/`, `stores/`, `utils/`, `agent/` and `agent/action/`: one whose name says that it is about cooking, the backpack, neighbors and the like (in the client only if it has to do with files of the layers, too: the local photo album is called album as well; and not a task in `agent/action/` that walks, holds a key down, eats or runs in the background), and one that only the folders and packages above use (in the client, neither a helper that knows nothing of them counts, nor a service that asks the network). In `catalog/`: an argument called `owned`, `stock` and the like, which is something of the player's own. In the `l2/` of a feature: a module that never goes through L1. What goes into `layers/` has to be named in `FRAMEWORK` of the test. The rest is for the reviewer, for example a page that works out for itself what takes the player's records to answer.

What is wrong in the folders and packages of the tables fails the tests: files that use each other the wrong way or go past an opening, a page that nobody can open. In the client a name is nowhere more than reported. The other folders belong to everybody: what is found there is only reported and refuses nothing, like the architecture check of `DESIGN.md`. The note stands in the output of the tests. On GitHub it also stands beside the file in "Files changed" of the pull request, and in the summary of the run. It is always headed "Layers (advisory)". If it is wrong about your file, leave the file where it is and say so in the pull request. Whether these are refused one day is for the maintainers to decide.

Every rule that refuses something has two examples in its test: an honest one that is only written differently, which passes, and one that would really go wrong, which is refused. A rule for which nobody can write both only reports.

In the packages of the agent, too, only what is certain and does harm is refused: the direction, the types, an input without its picture, and a lost stop. `PAIRS` in `tests/test_layers.py` has two forms for each rule: a mistake, with what the player or the next person would lose, which it refuses, and another way to write the same, just as right, which it lets pass. A rule without both only advises, for example on what a file is called, or whether every feature can need what goes into `layers/`. A new rule starts with these two as well.

A new package of the agent takes no line in any test: it is one because it has a `wiring/`, and the tests find it and hold it to the same rules.

The folders and packages in the tables may only be used from the top down. In the client that is `features/`, `components/items/`, `flows/`, `runs/`, `records/`, `catalog/`. Every task goes through `runs/`, so it knows nobody's record: which record to show in the end is handed in by the file in `flows/` that runs the task. Else the next task would bring its own, and whoever changes one would have to know them all. `services/` is none of these layers. It has the services of the whole program, and what asks the network. `runs/` and the layers above it may use it, `records/` and `catalog/` may not: looking at a record neither takes over the game window nor asks the network. The calls to the host in `utils/hostClient.ts` lie at the very bottom, and `records/` makes them there. When a file has moved that others still import by its old name, one line `export … from '@/…'` stays in its old place and passes it on, until nobody uses it any more; today these are `services/hostClient.ts` and `services/workbenchTask.ts`. Other features of the client only may not import a layer. The agent's other tasks may use `layers/` and `shared/`, but not the layers of a place.

## Where to change what

Each thing is decided in one place. These are about the game itself. Look here before you write something new. What does not say "client" is the agent's. The last column says who notices when a thing is decided again somewhere else, or changed on one side only. Where it says the reviewer, nothing else does: hold the change against this table.

| Thing | Place | Guarded by |
| --- | --- | --- |
| The icons that come with the program | `agent/shared/item_icons.py` | `tests/test_layers.py`: no module of a layer may open a picture file |
| Which items the game has, with their numbers, qualities and icons | `ListedItems` in `agent/shared/item_lists.py` | The reviewer |
| Which tabs the backpack has, and which place shows all of which kinds of things | `resource/data/item_places.json`, read by the agent and the client: the list at the stove comes first, then the tabs of the backpack from the top. An empty one is a tab whose things our lists do not have all of. What the game calls a tab and where its icon is: `BACKPACK_TABS` in `agent/shared/l2/backpack_panel.py` | One that the pages have no name for: the type check |
| Which pieces of furniture and which outfits a tab of the backpack shows all of | Client: `homeTab` in `catalog/backpackTabs.ts`. It reads `livingTabs.json`, which `scripts/sync_living_catalog.py` writes from the two catalogs. Hairstyles, eyes and the like are clothing in the handbook, and no tab shows them | `tests/test_living_catalog.py`: a list that was not written again after new data, and a new kind of which nobody has said whether the backpack shows it |
| Which ingredients a whole kind has, and what it is called | `resource/data/ingredient_kinds.json`, read by the agent and the client | Both read the one file, so nothing can differ. A second list only the reviewer can see |
| Whether a neighbor likes something: yes, no, both, or nobody knows | Client: `opinionOf` in `catalog/giftReactions.ts`. Whether to suggest it as a gift is another matter: `records/giftPlan/giftPlan.ts` | The reviewer. The gift suggestions (`records/giftPlan/giftSupply.ts`) still go through the lists themselves |
| Saying when something was; names one after the other | Client: `timeText` in `utils/uiText.ts`; `nameList` there | The reviewer |

## What does not hold yet, and the move

These folders were made in one move, and the code in them was left as it was. So some files still borrow from each other. That is listed in `client/tests/old-crossings.txt` and `tests/old_crossings.txt`, a block for each thing that belongs elsewhere. Whoever gives it its place turns the imports that use it and takes the block out. Lines only leave the two lists, and nothing new goes onto them.

Where a file stood and where it is now, and what a name was and what it is now, says `scripts/old_places.txt`.

**When your pull request is older than the move**, you need not solve the conflicts one by one. Commit your changes, then run these three lines on your branch (`upstream` is the remote of this repository; use your name for it):

```bash
git fetch upstream
git restore --source=upstream/main -- scripts/move_batch.py
uv run --no-project python scripts/move_batch.py --carry upstream/main
```

They make the same moves and changes of names on your branch and merge, so your pull request still has only your own changes. This needs git 2.40 or newer and takes a minute or two. Where you and others changed the same lines it stops: solve and commit as in any merge, and run it again. At the end run the type checks of both languages, since a file that you added may still use an old name.

To review such a move, run the script with `--check` and the commit before it. It does the same moves once more, so what it lists was changed by hand.

## Words

One word for each thing, in the names of new files as well. In the folders and packages of "Where a new file goes", the two tests say which word to use when a file name has one such as cuisine or bag. What stands in the last column has been released and stays.

| Thing | Use | Not | Released, stays |
| --- | --- | --- | --- |
| Cooking | cooking | cuisine | `config/cuisine/`, `get_cuisine_record`, `maapetit-cuisine-*` |
| The entry; what is cooked from it; the dishes to cook; the pieces to craft | recipe; dish; plan; queue | | |
| The lists at the stove | recipe list, ingredient list | catalog, inventory | |
| Game data | catalog | | |
| The stock on record; what may be used of it | inventory; stock | | |
| Backpack | backpack | bag | `/bag-scan`, `cache/bag-scan.json` |
| Collection album; handbook; collected | album; handbook; collected | owned | `maapetit-*-owned-v1` |
| A tick that says something is collected | mark | progress, owned, record | |
| Unlock; explore; learned | unlock; explore; learned | one for another | `target: "unlock"` in old plans |
| Quality; proficiency; stars | quality; proficiency; stars | tier, rarity | |
| Kept, by the host or on this device; held by a page; what a task has read; one task; calls; one thing done with several modules | record; store; reading; run; service; flow | | |
