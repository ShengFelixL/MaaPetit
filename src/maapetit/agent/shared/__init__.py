"""What stays the same whatever a task is about, a module for each thing:

- the things of the game: which there are and where their icons are (``item_lists``, ``item_icons``), what is counted as a
  material and where all of it can be seen (``materials``), which thing a name means that was read (``item_names``), and
  which one a cell shows (``item_cell``, ``item_pictures``, ``item_matching``, ``seen_cells``, ``kept_pictures``);
- what shows in more than one place: the backpack panel (``l2.backpack_panel``, ``backpack_grid``);
- what an account has in the backpack (``backpack_record``).

Any task of the agent uses these. They know no feature. The modules right in here say what is known, or what a picture shows,
and use no layer; those in a layer use ``maapetit.agent.layers``.
"""
