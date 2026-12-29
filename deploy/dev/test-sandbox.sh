# shellcheck shell=bash
# Sourced by the test scripts beside it. Makes a throwaway home with its own Git settings, removes it
# when the script ends and leaves the script in it.
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT
export HOME="$sandbox" PATH="$sandbox/bin:$PATH"
export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_GLOBAL="$sandbox/.gitconfig" GIT_CONFIG_NOSYSTEM=1
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
cd "$HOME" || exit
git config --global user.email dev@example.invalid
git config --global user.name Test
# A commit starts maintenance in the background. Its lock can vanish while cp reads the repository.
git config --global maintenance.auto false
