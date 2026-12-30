"""``carry.py`` on a small repository: what a move changes, what a review still has to read, and how a branch that was open meanwhile
comes over it."""

from pathlib import Path
import subprocess

import pytest

import carry

TABLE = """What stood where, and where it goes.

#1
The books
  client/src/components/shelf/BookControls.tsx -> client/src/components/items/BookButtons.tsx
  client/src/utils/bookCount.ts -> client/src/records/books/bookNumbers.ts
  client/src/stores/bookStore.ts -> client/src/records/books/bookStore.ts

#2
The stars
  client/src/utils/starMap.ts -> client/src/catalog/starMap.ts

#3
Photos
  src/maapetit/agent/photo_record.py -> src/maapetit/agent/photos/record.py
  src/maapetit/agent/older/l2/photo_cards.py -> src/maapetit/agent/photos/l2/cards.py
  src/maapetit/agent/older/l3/photo.py -> src/maapetit/agent/photos/l3/grid.py
  src/maapetit/agent/older/l4/photo_tour.py -> src/maapetit/agent/photos/l4/tour.py
"""
FILES = {
    "client/src/utils/bookCount.ts": "import { prices } from './prices';\nimport data from '../data/items.json';\nexport interface Book { pages: number }\nexport const count = prices;\n",
    "client/src/stores/bookStore.ts": "import { count } from '@/utils/bookCount';\nexport const useBooks = () => count;\n",
    "client/src/utils/prices.ts": "export const prices = 1;\n",
    "client/src/data/items.json": "{}\n",
    "client/src/utils/starMap.ts": "export {};\n",
    "client/src/components/shelf/BookControls.tsx": "import { useBooks } from '../../stores/bookStore';\nimport { count, type Book } from '../../utils/bookCount';\nimport { Thumb } from './Thumb';\n",
    "client/src/components/shelf/Thumb.tsx": "import { BookBadge } from './BookControls'; // see `utils/bookCount.ts`\n"
                                             "const load = async () => { const { count } = await import('@/utils/bookCount'); return count; };\n",
    "client/tests/book.test.ts": "vi.mock('../src/utils/bookCount', async () => ({ ...await vi.importActual<typeof import('@/utils/bookCount')>('@/utils/bookCount') }));\n",
    "src/maapetit/agent/__init__.py": "",
    "src/maapetit/agent/photo_record.py": '"""One account\'s record."""\n',
    "src/maapetit/agent/older/l2/__init__.py": 'from .photo_cards import Card, card_key\nfrom .other import Other\n\n__all__ = ["Card", "Other", "card_key"]\n',
    "src/maapetit/agent/older/l2/photo_cards.py": "from .other import Other\n\n\nclass Card: ...\n\n\ndef card_key(): ...\n",
    "src/maapetit/agent/older/l2/other.py": "class Other: ...\n",
    "src/maapetit/agent/older/l3/__init__.py": 'from maapetit.agent.older.l2.photo_cards import card_key\n\nfrom .photo import Macros\n\n__all__ = ["Macros", "card_key"]\n',
    "src/maapetit/agent/older/l3/photo.py": '"""Uses ``photo_cards.Card``."""\nfrom maapetit.agent.older.l2 import Card, Other\n\n\nclass Macros: ...\n',
    "src/maapetit/agent/older/l4/photo_tour.py": "from maapetit.agent import photo_record\nfrom maapetit.agent.older.l3 import Macros, card_key\n\nWHERE = photo_record.__name__\n",
    "tests/test_cards.py": 'from maapetit.agent.older.l2 import photo_cards\n\nNAME = "maapetit.agent.older.l2.photo_cards.Card"\n',
    "docs/page.md": "`older/l3/photo.py`, `l2/photo_cards.py`, `photo_record.py`, `photo_cards.Card` and `photo_record` of `client/src/utils/bookCount.ts`.\n",
}


@pytest.fixture
def repository(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    root = tmp_path / "repository"
    root.mkdir()
    monkeypatch.setattr(carry, "TABLE", tmp_path / "moves.txt")
    carry.TABLE.write_text(TABLE, encoding="utf-8", newline="\n")

    def git(*args: str) -> str:
        return subprocess.run(["git", *args], cwd=root, check=True, capture_output=True, text=True, encoding="utf-8").stdout

    git("init", "-q", "-b", "main")
    for key, value in {"user.name": "x", "user.email": "x@localhost", "core.autocrlf": "false"}.items():
        git("config", key, value)
    for path, text in FILES.items():
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_bytes(text.encode())
    git("add", "-A")
    git("commit", "-qm", "before")
    monkeypatch.chdir(root)
    return root, git


def move(title: str) -> None:
    """What a pull request does: the moves under this title of the table, in the checkout. What a person has to look at is printed."""
    before = carry.checkout()
    after, look = carry.done(before, [batch for batch in carry.batches(carry.TABLE.read_text(encoding="utf-8")) if batch.title == title])
    for path in before.texts.keys() - after.texts.keys():
        Path(path).unlink()
    for path, text in after.texts.items():
        if before.texts.get(path) != text:
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).write_text(text, encoding="utf-8", newline="\n")
    print(*look, sep="\n")


def feature(root: Path, git) -> None:
    """A branch that changes a file of the table, and has a new one that uses it."""
    git("switch", "-qc", "feature")
    (root / "client/src/utils/bookCount.ts").write_bytes(FILES["client/src/utils/bookCount.ts"].replace("= prices", "= prices + 1").encode())
    (root / "client/src/components/New.tsx").write_bytes(b"import { count } from '@/utils/bookCount';\n")
    git("add", "-A")
    git("commit", "-qm", "feature")


def the_move(root: Path, git, *lines: str) -> None:
    """The main line gets the move as one commit, as a pull request is merged."""
    git("switch", "-q", "main")
    move("The books")
    for path, text in zip(lines[::2], lines[1::2]):
        (root / path).write_text(text, encoding="utf-8", newline="\n")
    git("add", "-A")
    git("commit", "-qm", "refactor: the books (#1)")


def test_the_client(repository):
    root, _ = repository
    move("The books")
    read = lambda path: (root / "client" / path).read_text(encoding="utf-8")
    assert read("src/records/books/bookNumbers.ts").startswith("import { prices } from '@/utils/prices';\nimport data from '@/data/items.json';\n")
    # In a module they use each other, and from outside it is asked by its openings: what it reads and saves by one, all else by the other.
    assert read("src/records/books/bookStore.ts") == "import { count } from './bookNumbers';\nexport const useBooks = () => count;\n"
    assert read("src/components/items/BookButtons.tsx") == ("import { useBooks } from '@/records/books/store';\nimport { count, type Book } from '@/records/books';\n"
                                                            "import { Thumb } from '@/components/shelf/Thumb';\n")
    assert read("src/records/books/index.ts") == "export { count, type Book } from './bookNumbers';\n"
    assert read("src/records/books/store.ts") == "export { useBooks } from './bookStore';\n"
    assert read("src/components/shelf/Thumb.tsx") == ("import { BookBadge } from '@/components/items/BookButtons'; // see `records/books/bookNumbers.ts`\n"
                                                       "const load = async () => { const { count } = await import('@/records/books'); return count; };\n")
    # A test looks behind them: what it puts a stand-in for is the file.
    assert read("tests/book.test.ts") == ("vi.mock('../src/records/books/bookNumbers', async () => ({ ...await vi.importActual<typeof import('@/records/books/bookNumbers')>"
                                         "('@/records/books/bookNumbers') }));\n")
    assert not (root / "client/src/utils/bookCount.ts").exists() and (root / "client/src/utils/starMap.ts").exists()


def test_a_page_that_moves_in_beside_its_parts_still_finds_them(repository):
    root, _ = repository
    places = {"components/ShelfPage.tsx": "import { Board } from './boards';\n", "components/boards/index.ts": "export { Board } from './Board';\n",
              "components/boards/Board.tsx": "export const Board = 1;\n", "App.tsx": "import { Board } from '@/components/boards';\n"}
    for path, text in places.items():
        (file := root / "client/src" / path).parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8", newline="\n")
    moves = {"ShelfPage.tsx": "ShelfPage.tsx", "boards/index.ts": "index.ts", "boards/Board.tsx": "Board.tsx"}
    with carry.TABLE.open("a", encoding="utf-8", newline="\n") as table:
        table.write("\nThe shelf\n" + "".join(f"  client/src/components/{old} -> client/src/features/shelf/{new}\n" for old, new in moves.items()))
    move("The shelf")
    read = lambda path: (root / "client/src" / path).read_text(encoding="utf-8")
    assert (read("features/shelf/ShelfPage.tsx"), read("App.tsx")) == ("import { Board } from './index';\n", "import { Board } from '@/features/shelf';\n")


def test_what_is_loaded_as_a_whole_is_for_a_person_to_look_at(repository, capsys):
    root, _ = repository
    page = root / "client/src/components/Page.tsx"
    page.write_bytes(b"const load = () => import('@/utils/bookCount');\nconst one = () => import('@/utils/bookCount').then(({ count }) => count);\n")
    move("The books")
    assert page.read_bytes() == b"const load = () => import('@/records/books/bookNumbers');\nconst one = () => import('@/records/books').then(({ count }) => count);\n"
    assert "client/src/components/Page.tsx: it loads @/utils/bookCount as a whole" in capsys.readouterr().out


def test_an_opening_takes_in_what_is_missing(repository):
    """One that somebody wrote keeps its words, and says no name twice."""
    root, _ = repository
    index = root / "client/src/records/books/index.ts"
    index.parent.mkdir(parents=True)
    index.write_bytes(b"/** The books of the player */\nexport type { Book } from './bookNumbers';\nexport { shelves } from './shelves';\n")
    move("The books")
    assert index.read_bytes() == b"/** The books of the player */\nexport { count, type Book } from './bookNumbers';\nexport { shelves } from './shelves';\n"


def test_a_place_that_others_go_by_passes_the_file_on(repository):
    """``=>``: others keep the import they have, and the tests of theirs the stand-in there. Ours ask where the file is now, and so does
    every test that is about nobody who goes on asking there."""
    root, _ = repository
    table = carry.TABLE
    table.write_text(TABLE.replace("utils/starMap.ts ->", "utils/starMap.ts =>"), encoding="utf-8", newline="\n")
    old, now = "import '@/utils/starMap';\n", "import '@/catalog/starMap';\n"
    files = {"src/components/Sky.tsx": ("import '@/features/night/Night';\n" + old, False), "src/features/night/Night.tsx": (old, True),
             "tests/sky.test.ts": ("import './stubs/sky';\n" + old, False), "tests/stubs/sky.ts": ("import '@/components/Sky';\n", False),
             "tests/night.test.ts": ("import '@/features/night/Night';\nimport '@/components/Sky';\n" + old, True), "tests/all.test.ts": ("import.meta.glob('./*.ts');\nvi.mock('@/components/Sky', () => ({}));\n" + old, True)}
    for name, (text, _) in files.items():
        (root / "client" / name).parent.mkdir(parents=True, exist_ok=True)
        (root / "client" / name).write_text(text, encoding="utf-8", newline="\n")
    move("The stars")
    for name, (text, turned) in files.items():
        assert (root / "client" / name).read_text(encoding="utf-8") == (text.replace(old, now) if turned else text), name
    assert (root / "client/src/utils/starMap.ts").read_text(encoding="utf-8").endswith("export * from '@/catalog/starMap';\n")
    assert (root / "client/src/catalog/starMap.ts").read_bytes() == b"export {};\n"


def test_a_stand_in_and_a_question_about_a_module_go_along(repository):
    root, _ = repository
    config, asks = root / "client/vitest.config.ts", root / "client/tests/places.test.ts"
    config.write_bytes(rb"alias: [{ find: /^@\/utils\/bookCount$/, replacement: 'stub' }]")
    asks.write_bytes(b"expect(['utils/bookCount', 'utils/bookCounter'].map(where)).toEqual(['utils/bookCount.ts', undefined]);\n")
    move("The books")
    assert config.read_bytes() == rb"alias: [{ find: /^@\/records\/books\/bookNumbers$/, replacement: 'stub' }]"
    assert asks.read_bytes() == b"expect(['records/books/bookNumbers', 'utils/bookCounter'].map(where)).toEqual(['records/books/bookNumbers.ts', undefined]);\n"


def test_an_import_that_goes_past_a_stand_in_still_does(repository):
    """The tests put one there for ``@/services/host``. ``./host`` is the file itself, and must not turn into the other."""
    root, _ = repository
    (root / "client/vitest.config.ts").write_bytes(rb"alias: [{ find: /^@\/services\/host$/, replacement: 'stub' }]")
    (root / "client/src/services").mkdir()
    (root / "client/src/services/host.ts").write_bytes(b"export const ask = 1;\n")
    (root / "client/src/services/bookScan.ts").write_bytes(b"import { ask } from './host';\nimport { ask as again } from '@/services/host';\n")
    table = carry.TABLE
    table.write_text(TABLE.replace("The books\n", "The books\n  client/src/services/bookScan.ts -> client/src/flows/bookScan.ts\n"), encoding="utf-8", newline="\n")
    move("The books")
    assert (root / "client/src/flows/bookScan.ts").read_bytes() == b"import { ask } from '../services/host';\nimport { ask as again } from '@/services/host';\n"


def test_the_agent(repository, capsys):
    root, _ = repository
    move("Photos")
    read = lambda path: (root / "src/maapetit/agent" / path).read_text(encoding="utf-8")
    assert read("photos/l2/cards.py").startswith("from maapetit.agent.older.l2.other import Other\n")
    # A layer package passes nothing on of what went; a name of the layer below is passed on by the feature's own package.
    assert read("older/l2/__init__.py") == 'from .other import Other\n\n__all__ = ["Other"]\n'
    assert read("photos/l3/__init__.py").endswith('from maapetit.agent.photos.l2.cards import card_key\n\n__all__ = ["card_key"]\n')
    assert read("photos/l3/grid.py").startswith('"""Uses ``cards.Card``."""\nfrom maapetit.agent.older.l2 import Other\nfrom maapetit.agent.photos.l2.cards import Card\n')
    assert read("photos/l4/tour.py") == ("from maapetit.agent.photos import record as photo_record\nfrom maapetit.agent.photos.l3 import card_key\n"
                                             "from maapetit.agent.photos.l3.grid import Macros\n\nWHERE = photo_record.__name__\n")
    assert (root / "tests/test_cards.py").read_text(encoding="utf-8") == (
        'from maapetit.agent.photos.l2 import cards as photo_cards\n\nNAME = "maapetit.agent.photos.l2.cards.Card"\n')
    assert (root / "docs/page.md").read_text(encoding="utf-8") == (
        "`photos/l3/grid.py`, `photos/l2/cards.py`, `photos/record.py`, `photos.l2.cards.Card` and `photo_record` of `client/src/utils/bookCount.ts`.\n")
    assert "docs/page.md:1" in capsys.readouterr().out  # `photo_record` alone: a person has to look
    # What had other modules in it stays, and an emptied package goes.
    assert (root / "src/maapetit/agent/older/l2").exists() and not (root / "src/maapetit/agent/older/l3/__init__.py").exists()


def test_a_package_that_only_passes_names_on_is_made(repository):
    root, _ = repository
    agent = root / "src/maapetit/agent"
    (agent / "older/l1").mkdir()
    (agent / "older/l1/__init__.py").write_bytes(b"from .look import Look\n")
    (agent / "older/l1/look.py").write_bytes(b"class Look: ...\n")
    package, user = agent / "older/l2/__init__.py", agent / "older/l3/photo.py"
    package.write_bytes(b"from maapetit.agent.older.l1 import Look\n" + package.read_bytes().replace(b'"Other"', b'"Look", "Other"'))
    user.write_bytes(user.read_bytes().replace(b"import Card, Other", b"import Card, Look"))
    with open(carry.TABLE, "a", encoding="utf-8", newline="\n") as table:
        table.write("\nThe base\n  src/maapetit/agent/older/l1/__init__.py -> src/maapetit/agent/base/l1/__init__.py\n"
                    "  src/maapetit/agent/older/l1/look.py -> src/maapetit/agent/base/l1/look.py\n")
    move("The base")
    assert (agent / "base/l2/__init__.py").read_text(encoding="utf-8").endswith('from maapetit.agent.base.l1 import Look\n\n__all__ = ["Look"]\n')
    assert "from maapetit.agent.base.l2 import Look\n" in user.read_text(encoding="utf-8") and "Look" not in package.read_text(encoding="utf-8")


def test_a_place_cut_into_parts(repository):
    """Each part has layers of its own. What one takes from another is imported where it is, and named with the part."""
    root, _ = repository
    table = carry.TABLE
    table.write_text(TABLE.replace("photos/l2/cards.py", "photos/cards/l2/cards.py").replace("photos/l3/", "photos/grid/l3/"), encoding="utf-8", newline="\n")
    (root / "src/maapetit/agent/older/l3/photo.py").write_bytes(b'"""Uses ``l2/photo_cards.py``."""\nfrom maapetit.agent.older.l2 import Card\n\n\nclass Macros: ...\n')
    move("Photos")
    agent = root / "src/maapetit/agent/photos"
    assert (agent / "grid/l3/grid.py").read_bytes() == b'"""Uses ``cards/l2/cards.py``."""\nfrom maapetit.agent.photos.cards.l2.cards import Card\n\n\nclass Macros: ...\n'
    assert "from maapetit.agent.photos.grid.l3.grid import Macros\n" in (agent / "l4/tour.py").read_text(encoding="utf-8")
    assert all((agent / package / "__init__.py").is_file() for package in ("cards/l2", "grid/l3", "l4")), "each is a package"


def test_our_imports_stay_in_order(repository):
    """Sorted by module, what one module gives now in one statement, and the room below as it was."""
    root, _ = repository
    task = root / "src/maapetit/agent/older/l4/photo_tour.py"
    task.write_bytes(b"import sys\n\nfrom maapetit.agent import stamina\nfrom maapetit.agent.older.l2 import card_key\nfrom maapetit.agent.older.l2.photo_cards import Card\n\n\nclass Tour: ...\n")
    move("Photos")
    assert (root / "src/maapetit/agent/photos/l4/tour.py").read_bytes() == (
        b"import sys\n\nfrom maapetit.agent import stamina\nfrom maapetit.agent.photos.l2.cards import Card, card_key\n\n\nclass Tour: ...\n")


def test_a_package_that_is_no_layer_keeps_what_it_imports(repository):
    root, _ = repository
    package = root / "src/maapetit/agent/scenes/__init__.py"
    package.parent.mkdir()
    package.write_bytes(b"from maapetit.agent.older.l2.photo_cards import Card\n\n\nclass Scene(Card): ...\n")
    move("Photos")
    assert package.read_bytes() == b"from maapetit.agent.photos.l2.cards import Card\n\n\nclass Scene(Card): ...\n"


def test_a_variable_is_not_taken_for_a_module(repository, capsys):
    root, _ = repository
    (root / "src/maapetit/agent/photo_vision").mkdir()
    (root / "src/maapetit/agent/photo_vision/result.py").write_bytes(b"")
    table = carry.TABLE
    table.write_bytes(table.read_bytes().replace(b"Photos\n", b"Photos\n  src/maapetit/agent/photo_vision/result.py -> src/maapetit/agent/photos/vision/result.py\n"))
    test = root / "tests/test_result.py"
    test.write_bytes(b"from maapetit.agent.photo_vision import result\n\nassert vision.result(picture) and (l2 / \"photo_cards.py\").is_file()\n")
    move("Photos")
    assert test.read_bytes() == b"from maapetit.agent.photos.vision import result\n\nassert vision.result(picture) and (l2 / \"photos/l2/cards.py\").is_file()\n"
    assert "tests/test_result.py:3" in capsys.readouterr().out  # the path is put together there: a person has to look


def test_tests_go_along(repository):
    """They use each other and the files beside them."""
    root, _ = repository
    table = TABLE.replace("The books\n", "The books\n  client/tests/book.test.ts -> client/tests/bookNumbers.test.ts\n")
    carry.TABLE.write_text(table.replace("Photos\n", "Photos\n  tests/test_cards.py -> tests/test_photos.py\n"), encoding="utf-8", newline="\n")
    (root / "client/tests/stubs").mkdir()
    (root / "client/tests/stubs/shelf.ts").write_bytes(b"export {};\n")
    with open(root / "client/tests/book.test.ts", "ab") as test:
        test.write(b"import './stubs/shelf';\n")
    (root / "tests/test_tour.py").write_bytes(b"from tests import test_cards as cards\nfrom tests.test_cards import NAME\n")
    (root / "docs/page.md").write_bytes(b"See `tests/test_cards.py` and `test_cards.py`.\n")
    move("The books")
    move("Photos")
    assert (root / "client/tests/bookNumbers.test.ts").read_text(encoding="utf-8").endswith("import './stubs/shelf';\n")
    assert (root / "tests/test_tour.py").read_bytes() == b"from tests import test_photos as cards\nfrom tests.test_photos import NAME\n"
    assert (root / "tests/test_photos.py").read_bytes().startswith(b"from maapetit.agent.photos.l2 import cards as photo_cards\n")
    assert (root / "docs/page.md").read_bytes() == b"See `tests/test_photos.py` and `test_photos.py`.\n"
    assert not (root / "src/tests").exists()


def test_a_module_that_leaves_the_layers_is_named_by_its_place(repository):
    root, _ = repository
    table = carry.TABLE
    table.write_bytes(table.read_bytes().replace(b"photos/l2/cards.py", b"shared/cards.py"))
    move("Photos")
    assert (root / "docs/page.md").read_text(encoding="utf-8").startswith("`photos/l3/grid.py`, `shared/cards.py`, `photos/record.py`, `shared.cards.Card`")




def test_names_are_replaced_as_words(repository, capsys):
    root, _ = repository
    table, page, texts = carry.TABLE, root / "client/src/components/Page.tsx", root / "client/public/texts.json"
    table.write_bytes(table.read_bytes() + b"\nNames of the books, in client/src\n  BookBadge -> NovelBadge\n  useShelf -> useBooks\n")
    page.write_bytes(b"import { BookBadge } from './shelf/BookBadge';\nexport const Page = () => <BookBadge {...useShelf()}></BookBadge>; // BookBadges, book-badge/BookBadge\n")
    texts.parent.mkdir()
    texts.write_bytes(b'{"BookBadge": 1}\n')
    (root / "tests/test_cards.py").write_bytes(b"useShelf = 1  # as `useShelf()` of the client\n")
    move("Names of the books, in client/src")
    # Not a part of a path, nor of another word: a file is called what a move calls it.
    assert page.read_bytes() == (b"import { NovelBadge } from './shelf/BookBadge';\n"
                                 b"export const Page = () => <NovelBadge {...useBooks()}></NovelBadge>; // BookBadges, book-badge/BookBadge\n")
    # The agent has words of its own. Where it speaks of the client, a person has to look.
    assert (root / "tests/test_cards.py").read_bytes() == b"useShelf = 1  # as `useShelf()` of the client\n"
    look = capsys.readouterr().out
    assert "tests/test_cards.py:1" in look and "texts.json" not in look


def test_a_name_that_others_use_for_something_else_belongs_to_its_file(repository, capsys):
    """``path: old -> new``: turned in the file, in whoever takes it from there, and in their tests. In the other file it stays."""
    root, _ = repository
    agent, tests = root / "src/maapetit/agent", root / "tests"
    with open(carry.TABLE, "a", encoding="utf-8", newline="\n") as table:
        table.write("\nNames of the photos, in src/maapetit/agent\n  older/l2/photo_cards.py: card_key -> key_of\n  Macros -> photo\n")
    (agent / "letters.py").write_bytes(b"def card_key(): ...\n")
    (agent / "older/l3/photo.py").write_bytes(b"from maapetit.agent.older.l2 import card_key\n\n\ndef first(cards):\n    return card_key()\n")
    (tests / "test_letters.py").write_bytes(b"from maapetit.agent.letters import card_key\nfrom maapetit.agent.older.l2 import Card\n")
    (tests / "test_photo.py").write_bytes(b"from unittest.mock import patch\n\nplace = 'maapetit.agent.older.l3.photo'\nstand_in = patch(f'{place}.card_key')\n")
    (tests / "test_all.py").write_bytes(b"from maapetit.agent import letters\nfrom maapetit.agent.older.l3 import photo\n\nassert photo.card_key\n")
    (tests / "test_alias.py").write_bytes(b"from maapetit.agent.older.l3 import photo as Macros\n")
    move("Names of the photos, in src/maapetit/agent")
    read = lambda path: path.read_text(encoding="utf-8")
    assert "def key_of()" in read(agent / "older/l2/photo_cards.py") and "import Card, key_of\n" in read(agent / "older/l2/__init__.py")
    assert read(agent / "older/l3/photo.py").endswith("import key_of\n\n\ndef first(cards):\n    return key_of()\n")
    assert "{place}.key_of" in read(tests / "test_photo.py")
    assert read(agent / "letters.py") == "def card_key(): ...\n" and "letters import card_key" in read(tests / "test_letters.py")
    # This one has to do with both, and no import says whose name it is.
    assert "photo.card_key" in read(tests / "test_all.py") and "tests/test_all.py: said card_key, is it that of older/l2/photo_cards.py?" in capsys.readouterr().out
    assert read(tests / "test_alias.py") == "from maapetit.agent.older.l3 import photo\n", "no second name that is the first one"


def test_an_open_branch_comes_over_a_move(repository, capsys):
    root, git = repository
    feature(root, git)
    git("switch", "-q", "main")
    (root / "client/src/utils/prices.ts").write_bytes(b"export const prices = 2;\n")
    git("commit", "-qam", "somebody else")
    the_move(root, git, "docs/page.md", "By hand.\n")
    git("switch", "-q", "feature")
    carry.main(["main"])
    assert "a minute: #1\n" in capsys.readouterr().out and git("log", "-1", "--format=%s") != "feature\n"
    assert (root / "client/src/records/books/bookNumbers.ts").read_text(encoding="utf-8").endswith("export const count = prices + 1;\n")
    assert (root / "client/src/components/New.tsx").read_text(encoding="utf-8") == "import { count } from '@/records/books';\n"
    assert (root / "docs/page.md").read_text(encoding="utf-8") == "By hand.\n"
    # Of the branch's own there is no more to see than before, and nothing is left to merge.
    assert git("diff", "--name-only", "main").split() == ["client/src/components/New.tsx", "client/src/records/books/bookNumbers.ts"]
    assert git("rev-list", "HEAD..main") == ""


def test_places_and_names_come_over_together(repository):
    """The main line moved the files, and gave names of theirs another word in the next commit."""
    root, git = repository
    feature(root, git)
    the_move(root, git)
    with open(carry.TABLE, "a", encoding="utf-8", newline="\n") as table:
        table.write("\n#4\nNames of the books, in client/src\n  count -> pages\n")
    move("Names of the books, in client/src")
    git("commit", "-qam", "refactor: the names (#4)")
    git("switch", "-q", "feature")
    carry.main(["main"])
    assert (root / "client/src/components/New.tsx").read_bytes() == b"import { pages } from '@/records/books';\n"
    assert (root / "client/src/records/books/bookNumbers.ts").read_text(encoding="utf-8").endswith("export const pages = prices + 1;\n")
    assert git("diff", "--name-only", "main").split() == ["client/src/components/New.tsx", "client/src/records/books/bookNumbers.ts"]


def test_a_new_name_that_a_branch_needs_gets_into_the_opening(repository):
    """What the others had no use for is not handed on. The branch is the first that takes it."""
    root, git = repository
    feature(root, git)
    count = root / "client/src/utils/bookCount.ts"
    count.write_bytes(count.read_bytes() + b"export const doubled = count * 2;\n")
    (root / "client/src/components/New.tsx").write_bytes(b"import { doubled } from '@/utils/bookCount';\n")
    git("commit", "-qam", "feature")
    the_move(root, git)
    git("switch", "-q", "feature")
    carry.main(["main"])
    assert (root / "client/src/components/New.tsx").read_bytes() == b"import { doubled } from '@/records/books';\n"
    assert (root / "client/src/records/books/index.ts").read_bytes() == b"export { count, doubled, type Book } from './bookNumbers';\n"




def test_a_conflict_is_left_open_as_in_any_merge(repository):
    root, git = repository
    feature(root, git)
    (root / "docs/page.md").write_bytes(b"What the branch says.\n")
    git("commit", "-qam", "feature")
    the_move(root, git, "docs/page.md", "What the main line says.\n")
    git("switch", "-q", "feature")
    with pytest.raises(SystemExit, match="docs/page.md"):
        carry.main(["main"])
    assert git("diff", "--name-only", "--diff-filter=U") == "docs/page.md\n" and "<<<<<<<" in (root / "docs/page.md").read_text(encoding="utf-8")
    assert (root / "client/src/records/books/bookNumbers.ts").read_text(encoding="utf-8").endswith("export const count = prices + 1;\n")
    with pytest.raises(SystemExit, match="Commit your changes first"):
        carry.main(["main"])
    (root / "docs/page.md").write_bytes(b"Both.\n")
    git("commit", "-qam", "solved")
    carry.main(["main"])
    assert git("rev-list", "HEAD..main") == "" and (root / "docs/page.md").read_bytes() == b"Both.\n"



def test_a_file_in_the_way_stays_and_git_says_so(repository):
    root, git = repository
    feature(root, git)
    the_move(root, git)
    git("switch", "-q", "feature")
    mine = root / "client/src/records/books/bookNumbers.ts"
    mine.parent.mkdir(parents=True)
    mine.write_bytes(b"my notes")
    with pytest.raises(SystemExit, match="untracked working tree files would be overwritten"):
        carry.main(["main"])
    assert mine.read_bytes() == b"my notes" and git("log", "-1", "--format=%s") == "feature\n"


def test_a_review_reads_what_was_done_besides_moving(repository, capsys):
    root, _ = repository
    move("The books")
    (root / "docs/page.md").write_text("Another sentence.\n", encoding="utf-8")
    page = root / "client/src/components/items/BookButtons.tsx"
    page.write_bytes(page.read_bytes() + b"export const more = 1;\n")
    capsys.readouterr()
    carry.main(["--check", "#1", "HEAD"])
    assert capsys.readouterr().out == ("#1 moved 3 files and gave 0 names another word. More than that was changed in 2 files.\n"
                                       "  client/src/components/items/BookButtons.tsx\n  docs/page.md\n")
    with pytest.raises(SystemExit, match="has no #5"):
        carry.main(["--check", "5", "HEAD"])


@pytest.mark.parametrize("subject, moved", [("refactor: the books (#1)", True), ("Merge pull request #1 from somebody/books", True), ("fix: another one (#12)", False), ("1 book", False)])
def test_a_pull_request_is_known_by_its_number(repository, subject, moved):
    root, git = repository
    feature(root, git)
    the_move(root, git)
    git("commit", "-q", "--amend", "-m", subject)
    git("switch", "-q", "feature")
    assert [[batch.title for batch in step.done] for step in carry.steps("main")] == ([["The books"]] if moved else [])


def test_moves_with_something_between_them_are_two_steps(repository):
    """What the others did in between comes in at its place, and what was merged once is not done again."""
    root, git = repository
    feature(root, git)
    the_move(root, git)
    (root / "client/src/catalog").mkdir()
    (root / "client/src/components/Sky.tsx").write_bytes(b"import '@/utils/starMap';\n")
    git("add", "-A")
    git("commit", "-qm", "somebody else (#5)")
    move("The stars")
    git("add", "-A")
    git("commit", "-qm", "refactor: the stars (#2)")
    git("switch", "-q", "feature")
    assert len(carry.steps("main")) == 2
    carry.main(["main"])
    assert carry.steps("main") == [] and git("rev-list", "HEAD..main") == ""
    assert (root / "client/src/components/Sky.tsx").read_bytes() == b"import '@/catalog/starMap';\n"
    assert git("diff", "--name-only", "main").split() == ["client/src/components/New.tsx", "client/src/records/books/bookNumbers.ts"]
