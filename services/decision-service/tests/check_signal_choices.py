"""Check choice codes and description labels across the decision clients and services."""

import ast
from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[3]


class SignalChoicesTest(unittest.TestCase):
    def test_choice_codes_and_description_labels_match(self):
        django = ast.parse((ROOT / "backend/decision/models.py").read_text())
        signal = next(node for node in django.body
                      if isinstance(node, ast.ClassDef) and node.name == "Signal")
        frontend = (ROOT / "frontend/src/types/decision.ts").read_text()
        service = (ROOT / "services/decision-service/Decisions/Signals/DecisionSignalPatch.cs").read_text()

        for field in ("Metric", "Movement", "Period", "Comparison"):
            with self.subTest(field=field):
                choices = next(node for node in signal.body
                               if isinstance(node, ast.ClassDef) and node.name == field)
                django_labels = dict(ast.literal_eval(node.value) for node in choices.body
                                     if isinstance(node, ast.Assign))
                frontend_type = re.search(rf"export type Signal{field} =([^;]+);", frontend)
                self.assertIsNotNone(frontend_type)
                frontend_codes = set(re.findall(r"'([A-Z0-9_]+)'", frontend_type[1]))

                service_field = re.search(rf'\["{field.lower()}"\] = new\(\)\s*\{{([^}}]+)\}}', service)
                self.assertIsNotNone(service_field)
                service_labels = dict(re.findall(r'\["([A-Z0-9_]+)"\] = "([^"]*)"', service_field[1]))
                self.assertEqual(set(django_labels), frontend_codes)
                self.assertEqual(set(django_labels), set(service_labels))
                for code, label in django_labels.items():
                    expected = label.casefold()
                    if field == "Comparison":
                        expected = "" if code == "NONE" else f"vs {expected}"
                    self.assertEqual(expected, service_labels[code].casefold(), code)


if __name__ == "__main__":
    unittest.main()
