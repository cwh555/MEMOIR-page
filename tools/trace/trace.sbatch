#!/bin/bash
#SBATCH -J memoir_trace
#SBATCH --account=mst113264
#SBATCH --partition=8gpus
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --gres=gpu:1
#SBATCH --cpus-per-task=12
#SBATCH --time=00:15:00
#SBATCH --exclude=25a-hgpn001,25a-hgpn003,25a-hgpn036,25a-hgpn037,25a-hgpn038,25a-hgpn039,25a-hgpn143
#SBATCH -o /work/u2045749/MEMOIR-page/tools/trace/logs/%x_%j.out
#
# Traced MEMOIR run on SA-V val sav_029254 / object 000 (one GPU, no warm-up).
#   sbatch trace.sbatch            # paper config (release method.yaml unchanged)
#   sbatch trace.sbatch demo       # reduced node/token capacities (management events)
#   sbatch trace.sbatch both       # paper, then demo, in the same job
# Do not pass --mem or --export=NONE (CUDA was not visible inside jobs with them).
set -u -o pipefail
MODE=${1:-paper}
VIDEO=${VIDEO:-sav_029254}            # sbatch --export=ALL,VIDEO=sav_030268,OBJ=1 trace.sbatch paper
OBJ=${OBJ:-0}
OBJDIR=$(printf "%03d" $OBJ)
TRACE_DIR=/work/u2045749/MEMOIR-page/tools/trace
MEMOIR=/work/u2045749/MEMOIR
PY=/work/u2045749/env/venv/bin/python
SRC=/work/u2045749/memoir_frames/sav_val          # downloaded frames / annotations
OUT_ROOT=${OUT_ROOT:-/work/u2045749/memoir_trace}
CKPT=/work/u2045749/Memory-Framework-for-Video-Object-Segmentation/sam3_repo/checkpoints/sam3.pt

echo "node $(hostname) job ${SLURM_JOB_ID:-none} mode $MODE memoir $(git -C $MEMOIR rev-parse --short HEAD) start $(date +%T)"
nvidia-smi -L

# Fail fast (before any GPU work) when the inputs are not there.
for d in "$SRC/JPEGImages_24fps/$VIDEO" "$SRC/Annotations_6fps/$VIDEO/$OBJDIR"; do
    [ -d "$d" ] || { echo "MISSING $d"; exit 2; }
done
[ -f "$CKPT" ] || { echo "MISSING $CKPT"; exit 2; }

# Isolated dataset root holding only this video (symlinks, nothing is copied or moved).
DS=$OUT_ROOT/dataset
mkdir -p $DS/sav_val/JPEGImages_24fps $DS/sav_val/Annotations_6fps
ln -sfn $SRC/JPEGImages_24fps/$VIDEO $DS/sav_val/JPEGImages_24fps/$VIDEO
ln -sfn $SRC/Annotations_6fps/$VIDEO $DS/sav_val/Annotations_6fps/$VIDEO

export OMP_NUM_THREADS=8

# Preflight (CPU only, its own process hides the GPU): patch targets, FGAL logging copy vs the
# original kernel on 48 random 72x72 grids (C=3..256, with/without the region cap) + merge
# replay, PPR iteration logging vs original, per-region Avg-MaxSim copy, graph diff replay.
# Also warms the numba cache of the logging kernels for the traced run. ~30-60 s.
S=$(date +%s)
CUDA_VISIBLE_DEVICES="" $PY -u $TRACE_DIR/trace_run.py selftest --seeds 2 --tmp ${TMPDIR:-/tmp}/memoir_trace_selftest_$SLURM_JOB_ID \
    | grep -v "^    " || { echo "PREFLIGHT FAILED: tracing aborted (no GPU work done)"; exit 4; }
echo "preflight ok in $(( $(date +%s) - S ))s"

run_one() {
    local cap=$1
    local out=$OUT_ROOT/${VIDEO}_${cap}
    rm -rf "$out/eval"
    local S=$(date +%s)
    $PY -u $TRACE_DIR/trace_run.py run --capacity $cap --video $VIDEO --obj_id $OBJ \
        --dataset_root $DS --sam3_checkpoint $CKPT --out $out
    local rc=$?
    echo "trace $cap rc=$rc in $(( $(date +%s) - S ))s"
    [ $rc -eq 0 ] && $PY $TRACE_DIR/read_trace.py $out --check | tail -n 25
    return $rc
}

case $MODE in
    paper) run_one paper ;;
    demo)  run_one demo ;;
    both)  run_one paper; run_one demo ;;
    *) echo "unknown mode $MODE"; exit 2 ;;
esac
echo "end $(date +%T)"
