"""Retain the original WordCraft build command for existing release recipes."""
import argparse
from pathlib import Path

if __package__:
    from .craft_catalog import generate as _generate
else:
    from craft_catalog import generate as _generate


def generate(component):
    return _generate(component, 'wordcraft')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('component', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    args.output.write_text(generate(args.component), encoding='utf-8')
