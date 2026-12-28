"""Cooking: the data and records it uses, and the tasks on the layered framework (``maapetit.agent.layers``).

So much is done at the stove that the package is cut into parts, a folder for each thing, with layers of its own. They lean one way:

- ``ingredients``: the list of the ingredients, and the scan that counts them;
- ``recipes``: the list of the recipes, and the scan that reads what the player has learned;
- ``slots``: choosing the ingredients of each slot;
- ``stove``: one round, from what is checked before Start to what came of it;
- ``free``: free cooking;
- ``plans``: 自动做菜, the task that puts the others together, and exploring recipes.

Beside them is what a picture or the data alone answers, for all of them and for other tasks: ``catalog``, ``record``, ``groups``,
``stock`` (how much may be used), ``text`` and ``vision``. ``wiring`` has the entries of all its tasks.
"""
