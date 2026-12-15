"""Estimate fixed relative prices from independent intervals of weekly quota usage."""

from math import isfinite
from statistics import mean
from typing import Final

# Fresh input (including writes), cache hits and output (including reasoning).
Counters = tuple[float, float, float]
MIN_INTERVALS: Final = 12
CLAUDE: Final[Counters] = (1.0, 0.1, 5.0)
RAW: Final[Counters] = (1.0, 1.0, 1.0)


def amount(counters: Counters, weights: Counters) -> float:
    """Return weighted input-equivalent tokens."""
    return sum(count * weight for count, weight in zip(counters, weights, strict=True))


def _solve(rows: list[Counters]) -> Counters | None:
    """Fit points per token by least squares on scaled columns, rejecting nearly dependent mixes."""
    scales = tuple(max(column) for column in zip(*rows))
    if min(scales) <= 0:
        return None

    columns = [[row[index] / scale for row in rows] for index, scale in enumerate(scales)]
    matrix = [
        [sum(left * right for left, right in zip(column, other)) for other in columns] + [sum(column)]
        for column in columns
    ]
    for index in range(3):
        pivot = max(range(index, 3), key=lambda position: abs(matrix[position][index]))
        matrix[index], matrix[pivot] = matrix[pivot], matrix[index]
        divisor = matrix[index][index]
        if abs(divisor) < 0.001 * len(rows):
            return None

        matrix[index] = [value / divisor for value in matrix[index]]
        for position, row in enumerate(matrix):
            if position != index:
                matrix[position] = [value - row[index] * factor for value, factor in zip(row, matrix[index])]

    prices = [row[-1] / scale for row, scale in zip(matrix, scales)]
    if any(not isfinite(price) or price <= 0 for price in prices):
        return None

    return (1.0, prices[1] / prices[0], prices[2] / prices[0])


def estimate(rows: list[Counters]) -> Counters | None:
    """Require a better prediction than raw counts on the most recent quarter of the intervals."""
    if len(rows) < MIN_INTERVALS:
        return None

    split = len(rows) * 3 // 4
    training, validation = rows[:split], rows[split:]
    fitted = _solve(training)
    if fitted is None:
        return None

    def error(weights: Counters) -> float:
        reference = mean(amount(row, weights) for row in training)
        return mean(abs(amount(row, weights) / reference - 1) for row in validation)

    observed = error(fitted)
    if observed > 0.20 or observed >= 0.9 * error(RAW):
        return None

    return fitted
