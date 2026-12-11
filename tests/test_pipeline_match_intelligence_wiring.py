import ast
import unittest
from pathlib import Path


class PipelineMatchIntelligenceWiringTests(unittest.TestCase):
    def test_event_builder_is_imported_under_non_shadowed_name_and_called(self):
        source = (Path(__file__).resolve().parents[1] / "src" / "pipeline.py").read_text(encoding="utf-8")
        tree = ast.parse(source)

        aliases = [
            alias.asname
            for node in ast.walk(tree)
            if isinstance(node, ast.ImportFrom) and node.module == "src.match_intelligence"
            for alias in node.names
            if alias.name == "build_match_intelligence"
        ]
        self.assertIn("build_event_match_intelligence", aliases)

        local_definitions = [
            node.name for node in ast.walk(tree)
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
        ]
        self.assertNotIn("build_event_match_intelligence", local_definitions)

        called_names = [
            node.func.id for node in ast.walk(tree)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
        ]
        self.assertIn("build_event_match_intelligence", called_names)


if __name__ == "__main__":
    unittest.main()
