import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import CropDrag, { dragCrop } from '@/editor/CropDrag';

const crop = { focalX: 0.5, focalY: 0.5, zoom: 1 };

describe('dragCrop', () => {
  it('moves the focal point against the drag, only on an axis with slack', () => {
    // A 3:2 landscape in a square box: slack only horizontally (box 100 → drawn 150 wide).
    const c = dragCrop(crop, 25, 25, { w: 100, h: 100 }, 1.5);
    expect(c.focalX).toBeCloseTo(0.5 - 25 / 50);
    expect(c.focalY).toBe(0.5);
  });
  it('clamps to 0..1', () => {
    expect(dragCrop(crop, -1000, 0, { w: 100, h: 100 }, 1.5).focalX).toBe(1);
  });
});

describe('CropDrag', () => {
  it('previews on every move and commits once on release', () => {
    const onPreview = vi.fn();
    const onCommit = vi.fn();
    const onClick = vi.fn();
    render(<div style={{ position: 'relative' }}><CropDrag crop={crop} aspect={1.5} label="slot" onPreview={onPreview} onCommit={onCommit} onClick={onClick} /></div>);
    const el = screen.getByRole('button', { name: 'slot' });
    el.getBoundingClientRect = () => ({ width: 100, height: 100, x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 100, toJSON() {} });
    fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: 50, clientY: 50 });
    for (let x = 45; x >= 20; x -= 5) fireEvent.pointerMove(el, { pointerId: 1, clientX: x, clientY: 50 });
    expect(onPreview.mock.calls.length).toBeGreaterThan(3);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.pointerUp(el, { pointerId: 1, clientX: 20, clientY: 50 });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit.mock.calls[0][0].focalX).toBeGreaterThan(0.5);
    expect(onClick).not.toHaveBeenCalled();
  });
  it('a press without movement is a click', () => {
    const onClick = vi.fn();
    const onCommit = vi.fn();
    render(<CropDrag crop={crop} aspect={1.5} label="slot" onPreview={() => {}} onCommit={onCommit} onClick={onClick} />);
    const el = screen.getByRole('button', { name: 'slot' });
    fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(el, { pointerId: 1, clientX: 51, clientY: 50 });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });
});
