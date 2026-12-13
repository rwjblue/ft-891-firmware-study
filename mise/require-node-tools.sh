# Sourced by the website tasks. Only setup may install dependencies.
if [[ ! -f node_modules/typescript/bin/tsc ]]; then
  echo 'Missing Node dependencies. Run mise run setup first.' >&2
  exit 1
fi
