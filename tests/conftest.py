from __future__ import annotations

import os
import tempfile

# At module level, not in a fixture: ``app_settings`` fixes its directories at
# import time, so the home directory must be swapped before any test module
# imports ``core``. Without this the suite reads and writes the real data.
_home = tempfile.mkdtemp(prefix="cie_tests_")
os.environ["USERPROFILE"] = os.environ["HOME"] = _home
