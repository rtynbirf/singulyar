#!/usr/bin/env python3
"""Пересчёт готовности прототипа singulyar из LEDGER.md.
Читает таблицу СЧЁТЧИКИ, печатает готовность и остаток. Измеряется — не декларируется.
"""
import re
import sys

LEDGER = 'LEDGER.md'

def main():
    try:
        text = open(LEDGER, encoding='utf-8').read()
    except FileNotFoundError:
        sys.exit(f'не найден {LEDGER} — запускай из папки пакета')

    rows = re.findall(r'^\|\s*(W\d)[^|]*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|$', text, re.M)
    if not rows:
        sys.exit('не нашёл строк счётчиков в LEDGER.md')

    total = 0.0
    weight_sum = 0.0
    print(f"{'компонент':8s} {'вес':>6s} {'выполнено':>10s} {'статус':>8s}")
    for wid, weight, done in rows:
        w, d = float(weight), float(done)
        if d > w:
            print(f'{wid:8s} {w:6.1f} {d:10.2f}  ВНИМАНИЕ: выполнено больше веса — проверь LEDGER')
        total += min(d, w)
        weight_sum += w
        print(f'{wid:8s} {w:6.1f} {d:10.2f} {d / w * 100:7.1f}%')
    print('-' * 34)
    print(f'ГОТОВНОСТЬ: {total:.2f}%  |  ОСТАЛОСЬ: {weight_sum - total:.2f}%')
    if total >= weight_sum - 1e-9:
        print('ПРОТОТИП ПОЛНОСТЬЮ ГОТОВ — переходи к финальной сверке волны 6 и приёмке.')

if __name__ == '__main__':
    main()
