/** One note with every display and inline math shape the clipping specs check. Equations are tagged with ids by order. */
export const MATH_NOTE = String.raw`# Math cases

Intro paragraph with inline $\frac{a}{b}$ and $\sum_{i=1}^{n} x_i$ and $x^2$ and $\int_0^1 \frac{1}{1+t^2}\,dt$ inside plain text that wraps over a couple of lines so the line height can be compared.

Plain paragraph without math, same length as the one above so the line height can be compared to it and checked for drift.

$$\int_0^1 x^2 dx = \frac{1}{3}$$

$$
\sum_{n=1}^{\infty} \frac{1}{n^2} = \frac{\pi^2}{6}
$$

$$
\begin{pmatrix} 1 & 2 & 3 \\ 4 & 5 & 6 \\ 7 & 8 & 9 \\ 10 & 11 & 12 \\ 13 & 14 & 15 \end{pmatrix}
$$

$$
\begin{aligned} f(x) &= \frac{x^2 + 1}{x - 1} \\ g(x) &= \int_0^x \frac{\sin t}{t}\,dt \\ h(x) &= \sum_{k=0}^{n} \binom{n}{k} x^k \end{aligned}
$$

$$
f(x) = \begin{cases} \frac{1}{x} & x > 0 \\ 0 & x = 0 \\ -\frac{1}{x^2} & x < 0 \end{cases}
$$

$$
\cfrac{1}{1 + \cfrac{1}{1 + \cfrac{1}{1 + \cfrac{1}{x}}}} = \frac{\frac{a}{b}}{\frac{c}{\frac{d}{e}}}
$$

$$
a_1 + a_2 + a_3 + a_4 + a_5 + a_6 + a_7 + a_8 + a_9 + a_{10} + a_{11} + a_{12} + a_{13} + a_{14} + a_{15} + a_{16} + a_{17} + a_{18} + a_{19} + a_{20} + a_{21} + a_{22} + a_{23} + a_{24} + a_{25} + \frac{1}{2}
$$

$$
E = mc^2 \tag{1}
$$

$$
\frac{1
$$

Inline error $\undefinedcommand{x}$ in a sentence.

- List item with inline $\frac{p}{q}$ math.
- List item with display $$\int_0^1 x\,dx$$ math.

> Quote with inline $\sum_{i=1}^{n} i = \frac{n(n+1)}{2}$ math.

> [!note] Callout title
> Callout with inline $\frac{a}{b}$ and display:
>
> $$\int_0^1 x^2 dx = \frac{1}{3}$$

| Case | Formula |
| --- | --- |
| frac | $\frac{a}{b}$ |
| sum | $\sum_{i=1}^{n} i$ |

Closing paragraph after the last equation.
`;

export const MATH_IN_PARAGRAPH_NOTE = String.raw`# Math in a paragraph

Text before the equation
$$
\sum_{i} x_i
$$
text after it, with no blank lines around the block.

$$\frac{a}{b}$$
followed by more text.
`;
