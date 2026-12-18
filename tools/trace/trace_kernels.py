"""Logging copies of the FGAL numba kernels (tracing only).

``_fgal_log_njit`` and ``_coarsen_log_njit`` are line-for-line copies of
``_fgal_njit`` and ``_coarsen_regions_dynamic_njit`` in
``src/graph_memory/memory/edges/grouping/mst_agglomerative.py`` (MEMOIR release,
commit c2a60bf) with the same numba flags. The only additions are writes of each
accepted merge into preallocated log arrays. The tracer always runs the
ORIGINAL kernel for the labels the method uses and runs these copies only to
obtain the merge order; the two label arrays are compared on every call.

Merge log of ``_fgal_log_njit`` (one row per accepted union):
    log_edge[k]  index into the sorted edge arrays (src_s/dst_s) that triggered it
    log_dist[k]  corrected distance d_corr of that union (float32)
    log_phase[k] 0 = first ordinary pass, 1 = min-size cleanup, 2 = final pass
Merge log of ``_coarsen_log_njit``: (keep_label, absorbed_label, distance) in the
consecutive label space that was passed in.
"""

from __future__ import annotations

import numba
import numpy as np

from src.graph_memory.memory.edges.grouping.mst_agglomerative import (
    _cluster_distance_njit,
    _fgal_heap_pop_njit,
    _fgal_heap_push_njit,
    _fgal_heapify_njit,
    _find_root_njit,
    _init_region_stats_njit,
    _merge_fgal_roots_njit,
    _merge_region_stats_njit,
    _region_boundary_pairs_njit,
    _region_distance_njit,
)


@numba.njit(cache=True, fastmath=True)
def _fgal_log_njit(
    joint_flat,
    src,
    dst,
    threshold,
    size_k=np.float32(0.3),
    min_size=1,
    min_num_regions=0,
):
    N = joint_flat.shape[0]
    parent = np.arange(N, dtype=np.int64)
    rank = np.zeros(N, dtype=np.int8)
    mean = joint_flat.copy()
    var = np.zeros(N, dtype=np.float32)
    size = np.ones(N, dtype=np.float32)
    version = np.zeros(N, dtype=np.int64)
    region_count = N
    support = max(1, int(min_size))
    floor = max(0, int(min_num_regions))
    small_count = N if support > 1 else 0
    mature_count = 0 if support > 1 else N

    log_edge = np.full(max(1, N), -1, dtype=np.int64)
    log_dist = np.zeros(max(1, N), dtype=np.float32)
    log_phase = np.zeros(max(1, N), dtype=np.int8)
    n_log = 0

    for idx in range(src.size):
        a = _find_root_njit(parent, src[idx])
        b = _find_root_njit(parent, dst[idx])
        if a == b:
            continue
        a_small = size[a] < support
        b_small = size[b] < support
        if floor > 0 and mature_count < floor and a_small != b_small:
            continue
        if (not a_small) and (not b_small) and floor > 0 and mature_count <= floor:
            continue

        d_corr = _cluster_distance_njit(a, b, mean, var)
        smaller = size[a] if size[a] < size[b] else size[b]
        if d_corr >= threshold + size_k / smaller:
            continue

        root = _merge_fgal_roots_njit(
            a, b, parent, rank, mean, var, size, version
        )
        log_edge[n_log] = idx
        log_dist[n_log] = d_corr
        log_phase[n_log] = 0
        n_log += 1
        region_count -= 1
        if a_small:
            small_count -= 1
        else:
            mature_count -= 1
        if b_small:
            small_count -= 1
        else:
            mature_count -= 1
        if size[root] < support:
            small_count += 1
        else:
            mature_count += 1

    if small_count > 0:
        heap = np.empty(src.size, dtype=np.int64)
        heap_size = 0
        candidate_int = np.empty((src.size, 5), dtype=np.int64)
        candidate_score = np.empty(src.size, dtype=np.float32)

        for idx in range(src.size):
            u = np.int64(src[idx])
            v = np.int64(dst[idx])
            a = _find_root_njit(parent, u)
            b = _find_root_njit(parent, v)
            if a == b:
                continue
            a_small = size[a] < support
            b_small = size[b] < support
            if not a_small and not b_small:
                continue
            priority = np.int64(
                1 if floor > 0 and mature_count < floor and a_small != b_small else 0
            )
            candidate_int[idx, 0] = priority
            candidate_int[idx, 1] = np.int64(a)
            candidate_int[idx, 2] = np.int64(b)
            candidate_int[idx, 3] = version[a]
            candidate_int[idx, 4] = version[b]
            candidate_score[idx] = _cluster_distance_njit(a, b, mean, var)
            heap[heap_size] = np.int64(idx)
            heap_size += 1

        _fgal_heapify_njit(
            heap,
            heap_size,
            candidate_int,
            candidate_score,
            src,
            dst,
        )

        while small_count > 0:
            if heap_size == 0:
                return (np.empty(N, dtype=np.int32), np.int32(1),
                        log_edge, log_dist, log_phase, n_log)
            edge_idx, heap_size = _fgal_heap_pop_njit(
                heap,
                heap_size,
                candidate_int,
                candidate_score,
                src,
                dst,
            )
            priority = candidate_int[edge_idx, 0]
            old_a = candidate_int[edge_idx, 1]
            old_b = candidate_int[edge_idx, 2]
            old_va = candidate_int[edge_idx, 3]
            old_vb = candidate_int[edge_idx, 4]
            u = np.int64(src[edge_idx])
            v = np.int64(dst[edge_idx])
            a = _find_root_njit(parent, u)
            b = _find_root_njit(parent, v)
            if a == b:
                continue
            a_small = size[a] < support
            b_small = size[b] < support
            if not a_small and not b_small:
                continue
            current_priority = np.int64(
                1 if floor > 0 and mature_count < floor and a_small != b_small else 0
            )
            stale = (
                a != old_a or b != old_b
                or version[a] != old_va or version[b] != old_vb
                or current_priority != priority
            )
            if stale:
                candidate_int[edge_idx, 0] = current_priority
                candidate_int[edge_idx, 1] = np.int64(a)
                candidate_int[edge_idx, 2] = np.int64(b)
                candidate_int[edge_idx, 3] = version[a]
                candidate_int[edge_idx, 4] = version[b]
                candidate_score[edge_idx] = _cluster_distance_njit(
                    a, b, mean, var
                )
                heap_size = _fgal_heap_push_njit(
                    heap,
                    heap_size,
                    edge_idx,
                    candidate_int,
                    candidate_score,
                    src,
                    dst,
                )
                continue
            if current_priority > 0:
                return (np.empty(N, dtype=np.int32), np.int32(2),
                        log_edge, log_dist, log_phase, n_log)

            root = _merge_fgal_roots_njit(
                a, b, parent, rank, mean, var, size, version
            )
            log_edge[n_log] = edge_idx
            log_dist[n_log] = candidate_score[edge_idx]
            log_phase[n_log] = 1
            n_log += 1
            region_count -= 1
            if a_small:
                small_count -= 1
            else:
                mature_count -= 1
            if b_small:
                small_count -= 1
            else:
                mature_count -= 1
            if size[root] < support:
                small_count += 1
            else:
                mature_count += 1

    for idx in range(src.size):
        if floor > 0 and region_count <= floor:
            break
        a = _find_root_njit(parent, src[idx])
        b = _find_root_njit(parent, dst[idx])
        if a == b:
            continue
        d_corr = _cluster_distance_njit(a, b, mean, var)
        smaller = size[a] if size[a] < size[b] else size[b]
        if d_corr >= threshold + size_k / smaller:
            continue
        _merge_fgal_roots_njit(
            a, b, parent, rank, mean, var, size, version
        )
        log_edge[n_log] = idx
        log_dist[n_log] = d_corr
        log_phase[n_log] = 2
        n_log += 1
        region_count -= 1

    labels = np.empty(N, dtype=np.int32)
    for i in range(N):
        labels[i] = np.int32(_find_root_njit(parent, i))
    return labels, np.int32(0), log_edge, log_dist, log_phase, n_log


@numba.njit(cache=True, fastmath=True)
def _coarsen_log_njit(joint_flat, labels_flat, src, dst, max_num_regions):
    labels = labels_flat.copy()
    log_keep = np.full(max(1, labels.size), -1, dtype=np.int64)
    log_gone = np.full(max(1, labels.size), -1, dtype=np.int64)
    log_dist = np.zeros(max(1, labels.size), dtype=np.float32)
    n_log = 0
    max_regions = int(max_num_regions)
    if max_regions <= 0 or labels.size == 0:
        return labels, np.int32(0), log_keep, log_gone, log_dist, n_log

    n_regions = int(labels.max()) + 1
    if n_regions <= max_regions:
        return labels, np.int32(0), log_keep, log_gone, log_dist, n_log

    active, size, mean, var, version = _init_region_stats_njit(joint_flat, labels)
    pair_a, pair_b = _region_boundary_pairs_njit(labels, src, dst, n_regions)
    if pair_a.size == 0:
        return labels, np.int32(1), log_keep, log_gone, log_dist, n_log

    parent = np.arange(n_regions, dtype=np.int64)
    cache_a = np.full(pair_a.size, -1, dtype=np.int64)
    cache_b = np.full(pair_a.size, -1, dtype=np.int64)
    cache_va = np.full(pair_a.size, -1, dtype=np.int64)
    cache_vb = np.full(pair_a.size, -1, dtype=np.int64)
    cache_score = np.zeros(pair_a.size, dtype=np.float32)
    region_count = n_regions

    while region_count > max_regions:
        best_a = -1
        best_b = -1
        best_score = np.float32(np.inf)
        best_lo = np.int64(1 << 60)
        best_hi = np.int64(1 << 60)

        for e in range(pair_a.size):
            a = int(pair_a[e])
            while parent[a] != a:
                parent[a] = parent[parent[a]]
                a = int(parent[a])
            b = int(pair_b[e])
            while parent[b] != b:
                parent[b] = parent[parent[b]]
                b = int(parent[b])
            if a == b:
                continue

            va = version[a]
            vb = version[b]
            if cache_a[e] == a and cache_b[e] == b and cache_va[e] == va and cache_vb[e] == vb:
                score = cache_score[e]
            else:
                score = _region_distance_njit(a, b, mean, var)
                cache_a[e] = a
                cache_b[e] = b
                cache_va[e] = va
                cache_vb[e] = vb
                cache_score[e] = score

            lo = a if a < b else b
            hi = b if a < b else a
            if score < best_score or (score == best_score and (lo < best_lo or (lo == best_lo and hi < best_hi))):
                best_score = score
                best_a = a
                best_b = b
                best_lo = lo
                best_hi = hi

        if best_a < 0 or best_b < 0:
            return labels, np.int32(2), log_keep, log_gone, log_dist, n_log
        if size[best_a] < size[best_b]:
            best_a, best_b = best_b, best_a
        parent[best_b] = best_a
        _merge_region_stats_njit(best_a, best_b, active, size, mean, var, version)
        log_keep[n_log] = best_a
        log_gone[n_log] = best_b
        log_dist[n_log] = best_score
        n_log += 1
        region_count -= 1

    for i in range(labels.size):
        root = int(labels[i])
        while parent[root] != root:
            parent[root] = parent[parent[root]]
            root = int(parent[root])
        labels[i] = np.int32(root)
    return labels, np.int32(0), log_keep, log_gone, log_dist, n_log


# ---------------------------------------------------------------------------
# Plain-numpy helpers shared by the tracer, the self-test and read_trace.py
# ---------------------------------------------------------------------------

def edge_code(src_cell, dst_cell, width):
    """Encode a right/down grid edge as cell*2 + (1 if vertical else 0)."""
    src_cell = np.asarray(src_cell, dtype=np.int64)
    dst_cell = np.asarray(dst_cell, dtype=np.int64)
    lo = np.minimum(src_cell, dst_cell)
    hi = np.maximum(src_cell, dst_cell)
    vertical = (hi - lo) == int(width)
    horizontal = (hi - lo) == 1
    if not np.all(vertical | horizontal):
        raise ValueError("edge_code: non 4-neighbour edge")
    return lo * 2 + vertical.astype(np.int64)


def decode_edge_code(code, width):
    code = np.asarray(code, dtype=np.int64)
    u = code // 2
    v = np.where(code % 2 == 1, u + int(width), u + 1)
    return u, v


def same_partition(a, b):
    """True when two label arrays describe the same partition (up to relabelling)."""
    a = np.asarray(a).reshape(-1)
    b = np.asarray(b).reshape(-1)
    if a.shape != b.shape:
        return False
    _, ia = np.unique(a, return_inverse=True)
    _, ib = np.unique(b, return_inverse=True)
    pairs = np.unique(np.stack([ia, ib], 1), axis=0)
    return len(pairs) == ia.max() + 1 == ib.max() + 1


def replay_merges(n_cells, pairs):
    """Union-find replay of (cell_u, cell_v) pairs from singletons.

    Returns consecutive labels ordered by the smallest cell of each region.
    """
    parent = np.arange(int(n_cells), dtype=np.int64)

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for u, v in pairs:
        ru, rv = find(int(u)), find(int(v))
        if ru != rv:
            if ru < rv:
                parent[rv] = ru
            else:
                parent[ru] = rv
    roots = np.array([find(i) for i in range(int(n_cells))], dtype=np.int64)
    _, labels = np.unique(roots, return_inverse=True)
    return labels.astype(np.int32)
