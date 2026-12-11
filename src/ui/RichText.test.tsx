import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RichText } from './RichText';

const html = (text: string) => renderToStaticMarkup(<RichText text={text} />);

describe('RichText', () => {
  it('turns markdown bold and italics into real formatting', () => {
    expect(html('Profit was **₦45,000** this *month*.')).toBe('<p>Profit was <strong>₦45,000</strong> this <em>month</em>.</p>');
    expect(html('__Pen A__ laid _well_')).toBe('<p><strong>Pen A</strong> laid <em>well</em></p>');
  });

  it('accepts the HTML tags some models send, without trusting any HTML', () => {
    expect(html('<b>230 eggs</b> and <i>2 deaths</i><br>Done')).toBe('<p><strong>230 eggs</strong> and <em>2 deaths</em><br/>Done</p>');
    expect(html('<script>alert(1)</script> <img src=x onerror=alert(1)>')).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(1)&gt;</p>');
  });

  it('keeps ordinary symbols such as "<", "*" and "_" in numbers and names', () => {
    expect(html('Fewer than 5 < 10, 2 * 3 = 6, Pen_A')).toBe('<p>Fewer than 5 &lt; 10, 2 * 3 = 6, Pen_A</p>');
  });

  it('makes lists and headings', () => {
    expect(html('### Today\n- **Eggs:** 230\n* Deaths: 2\n\n1. Log feed\n2) Check water')).toBe(
      '<p><strong>Today</strong></p><ul><li><strong>Eggs:</strong> 230</li><li>Deaths: 2</li></ul><ol><li>Log feed</li><li>Check water</li></ol>',
    );
  });

  it('shows inline code and keeps single line breaks', () => {
    expect(html('Type `log`\nthen send')).toBe('<p>Type <code>log</code><br/>then send</p>');
  });
});
