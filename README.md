# 把尚未合并的 PR 接到移动文件后的主线

主仓库的重构 PR（[#1736](https://github.com/architect9331/MaaPetit/pull/1736) 到 [#1749](https://github.com/architect9331/MaaPetit/pull/1749)）移动了一批文件，也改了一些名字。在它们之前创建的 PR，合并主线时会遇到大量冲突。

这个脚本先在您的分支上做同样的移动和改名，再合并主线。剩下的冲突，只有双方都改了同几行的地方。PR 里仍然只有您自己的改动。

## 用法

先提交并推送您的改动，然后在您的分支上运行：

```bash
git clone --depth 1 -b carry-over https://github.com/ShengFelixL/maapetit ../carry-over
git fetch upstream
uv run --no-project python ../carry-over/carry.py upstream/main
```

`upstream` 是指向主仓库的远端，名字不同时请替换。需要 git 2.40 或更新的版本，用时一到两分钟。

- **中途停下**：双方改了同几行。按平常的方式解决冲突并提交，再运行一次最后一条命令，脚本会继续。
- **完成以后**：运行两种语言的类型检查。您新增的文件里，可能还有旧的位置或名字需要手工修改。
- **撤销**：脚本只在本地提交，不会推送。用 `git reset --hard origin/<分支名>` 回到推送过的状态。

## 审阅移动文件的 PR

检出那个 PR，再运行：

```bash
uv run --no-project python ../carry-over/carry.py --check 1736 upstream/main
```

第一个参数是 PR 编号，第二个是它之前的提交。脚本在之前的提交上重做一遍移动，列出除移动以外还有改动的文件，审阅时只需要看这些。

## 这里的文件

| 文件 | 内容 |
| --- | --- |
| `moves.txt` | 对照表：每个文件和名字原来是什么、现在是什么，按 PR 编号分段 |
| `carry.py` | 脚本 |
| `test_carry.py` | 脚本的测试：`uv run --no-project --with pytest pytest test_carry.py` |

移动之前创建的 PR 都处理完以后，这个分支会删除。

---

# Bringing an open pull request over the moves

The restructuring pull requests of the main repository ([#1736](https://github.com/architect9331/MaaPetit/pull/1736) to [#1749](https://github.com/architect9331/MaaPetit/pull/1749)) moved many files and renamed some things. A pull request opened before them meets a lot of conflicts when it merges the main line.

This script makes the same moves on your branch first and merges then. What is left to solve is only where you and others changed the same lines. Your pull request keeps your own changes and nothing else.

Commit and push your changes, then run the three commands above on your branch (`upstream` is the remote of the main repository). It needs git 2.40 or newer and takes a minute or two. When it stops, solve the conflict as in any merge, commit, and run the last command again. Afterwards run the type checks of both languages: files that are new in your branch may still name an old place. Nothing is pushed, so `git reset --hard origin/<your branch>` takes you back.

To review a pull request that moves files, check it out and run `carry.py --check <number> <the commit before it>`: it lists the files in which more was changed than moving.
