# Serialize heavy work across worktrees

Deep proofs and benchmarks in separate sessions compete for the same CPU and memory on the shared server. A machine-wide lock makes a second job wait and releases the reservation when the holder exits. A separate lock inside each checkout would leave the other worktrees uncoordinated.
