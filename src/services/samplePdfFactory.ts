import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { FolderItem, NoteFileItem } from '../types';
import {
  formatDateLabel,
  getSetting,
  putFile,
  putFolder,
  putPdfBlob,
  setSetting,
} from './offlineDb';

async function createMathPdfBuffer(
  title: string,
  subtitle: string,
  formulas: string[],
  notes: string[],
  drawCircle: boolean
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);

  // Page 1: Concepts & Geometry Diagram
  const page1 = doc.addPage([595.28, 841.89]); // A4
  const { height } = page1.getSize();

  page1.drawText('NOTES STUDY ARCHIVE', {
    x: 56,
    y: height - 56,
    size: 10,
    font: fontBold,
    color: rgb(0.35, 0.45, 0.6),
  });

  page1.drawText(title, {
    x: 56,
    y: height - 88,
    size: 24,
    font: fontBold,
    color: rgb(0.08, 0.1, 0.15),
  });

  page1.drawText(subtitle, {
    x: 56,
    y: height - 114,
    size: 12,
    font: fontRegular,
    color: rgb(0.35, 0.38, 0.45),
  });

  page1.drawLine({
    start: { x: 56, y: height - 132 },
    end: { x: 539, y: height - 132 },
    thickness: 1,
    color: rgb(0.85, 0.87, 0.9),
  });

  let yPos = height - 170;
  page1.drawText('Key Theorems & Equations', {
    x: 56,
    y: yPos,
    size: 14,
    font: fontBold,
    color: rgb(0.1, 0.15, 0.25),
  });
  yPos -= 28;

  for (const formula of formulas) {
    page1.drawRectangle({
      x: 56,
      y: yPos - 10,
      width: 483,
      height: 30,
      color: rgb(0.96, 0.97, 0.99),
      borderColor: rgb(0.86, 0.9, 0.95),
      borderWidth: 1,
    });
    page1.drawText(formula, {
      x: 70,
      y: yPos,
      size: 12,
      font: fontBold,
      color: rgb(0.12, 0.2, 0.35),
    });
    yPos -= 44;
  }

  // Vector diagram
  const diagCenterX = 297;
  const diagCenterY = yPos - 125;
  page1.drawLine({
    start: { x: 130, y: diagCenterY },
    end: { x: 465, y: diagCenterY },
    thickness: 1,
    color: rgb(0.65, 0.7, 0.78),
  });
  page1.drawLine({
    start: { x: diagCenterX, y: diagCenterY - 110 },
    end: { x: diagCenterX, y: diagCenterY + 110 },
    thickness: 1,
    color: rgb(0.65, 0.7, 0.78),
  });

  if (drawCircle) {
    page1.drawCircle({
      x: diagCenterX + 20,
      y: diagCenterY + 10,
      size: 76,
      borderColor: rgb(0.05, 0.48, 0.82),
      borderWidth: 2,
    });
    page1.drawCircle({
      x: diagCenterX + 20,
      y: diagCenterY + 10,
      size: 3,
      color: rgb(0.85, 0.15, 0.15),
    });
    page1.drawLine({
      start: { x: diagCenterX + 20, y: diagCenterY + 10 },
      end: { x: diagCenterX + 74, y: diagCenterY + 64 },
      thickness: 1.5,
      color: rgb(0.85, 0.15, 0.15),
    });
    page1.drawText('Center C(h, k), Radius r', {
      x: diagCenterX + 34,
      y: diagCenterY + 24,
      size: 10,
      font: fontRegular,
      color: rgb(0.2, 0.25, 0.35),
    });
  } else {
    page1.drawLine({
      start: { x: 155, y: diagCenterY - 75 },
      end: { x: 440, y: diagCenterY + 85 },
      thickness: 2,
      color: rgb(0.05, 0.48, 0.82),
    });
    page1.drawText('y = mx + c   (Slope m = tan theta)', {
      x: 210,
      y: diagCenterY + 45,
      size: 10,
      font: fontRegular,
      color: rgb(0.2, 0.25, 0.35),
    });
  }

  let noteY = diagCenterY - 145;
  page1.drawText('Lecture Summary (Select text to highlight or write notes below)', {
    x: 56,
    y: noteY,
    size: 13,
    font: fontBold,
    color: rgb(0.1, 0.15, 0.25),
  });
  noteY -= 24;

  for (const line of notes) {
    page1.drawText(line, {
      x: 56,
      y: noteY,
      size: 11,
      font: fontRegular,
      color: rgb(0.22, 0.25, 0.3),
    });
    noteY -= 20;
  }

  // Page 2: Practice Problems Workspace
  const page2 = doc.addPage([595.28, 841.89]);
  page2.drawText(`${title} — Practice Worksheet`, {
    x: 56,
    y: height - 64,
    size: 18,
    font: fontBold,
    color: rgb(0.08, 0.1, 0.15),
  });

  page2.drawText(
    'Use the Pen or Highlighter tool to work through each problem directly on this page.',
    {
      x: 56,
      y: height - 92,
      size: 11,
      font: fontRegular,
      color: rgb(0.35, 0.38, 0.45),
    }
  );

  for (let i = 1; i <= 3; i++) {
    const boxTop = height - 135 - (i - 1) * 210;
    page2.drawText(`Problem ${i}: Derive the locus and verify boundary conditions for case ${i}.`, {
      x: 56,
      y: boxTop,
      size: 12,
      font: fontBold,
      color: rgb(0.12, 0.16, 0.24),
    });
    page2.drawRectangle({
      x: 56,
      y: boxTop - 165,
      width: 483,
      height: 150,
      borderColor: rgb(0.84, 0.86, 0.9),
      borderWidth: 1,
    });
  }

  return doc.save();
}

export async function ensureStarterWorkspaceLocal(): Promise<void> {
  const alreadySeeded = await getSetting<boolean>('seededLocal_v1');
  if (alreadySeeded) return;

  const now = Date.now();
  const dateLabel = formatDateLabel(now);

  const folders: FolderItem[] = [
    {
      id: 'folder_maths',
      name: 'MATHS',
      parentId: 'root',
      createdAtMs: now - 5000,
      updatedAtMs: now - 5000,
      synced: false,
    },
    {
      id: 'folder_circle',
      name: 'CIRCLE',
      parentId: 'folder_maths',
      createdAtMs: now - 4000,
      updatedAtMs: now - 4000,
      synced: false,
    },
    {
      id: 'folder_straight_lines',
      name: 'STRAIGHT LINES',
      parentId: 'folder_maths',
      createdAtMs: now - 3000,
      updatedAtMs: now - 3000,
      synced: false,
    },
  ];

  for (const folder of folders) {
    await putFolder(folder);
  }

  const circleSpecs = [
    {
      id: 'file_circle_8',
      name: 'circle -8.pdf',
      title: 'Circle Lecture 08: Radical Axis & Coaxial System',
      subtitle: 'Coordinate Geometry · Module 8 · Circle Family',
      formulas: [
        'Radical Axis: S1 - S2 = 0  (2(g1 - g2)x + 2(f1 - f2)y + c1 - c2 = 0)',
        'Orthogonal Circles Condition: 2g1*g2 + 2f1*f2 = c1 + c2',
        'Coaxial Family: S + lambda * L = 0',
      ],
      notes: [
        '1. The radical axis is always perpendicular to the line joining the centers.',
        '2. Power of a point P(x1, y1) with respect to circle S = 0 is S1.',
        '3. Radical center of three non-collinear circles has equal tangent lengths.',
      ],
      accessGranted: true,
    },
    {
      id: 'file_circle_7',
      name: 'circle -7.pdf',
      title: 'Circle Lecture 07: Common Tangents & Chords',
      subtitle: 'Coordinate Geometry · Module 7 · Tangency',
      formulas: [
        'Direct Common Tangents Count: Compare d with |r1 - r2| and r1 + r2',
        'Length of Direct Tangent: sqrt(d^2 - (r1 - r2)^2)',
        'Chord of Contact from (x1, y1): T = 0',
      ],
      notes: [
        '1. When d > r1 + r2, there are 4 common tangents (2 direct, 2 transverse).',
        '2. Equation of chord bisected at (x1, y1) is given by T = S1.',
        '3. Director circle of x^2 + y^2 = r^2 is x^2 + y^2 = 2r^2.',
      ],
      accessGranted: true,
    },
    {
      id: 'file_circle_6',
      name: 'circle -6.pdf',
      title: 'Circle Lecture 06: Tangent & Normal Equations',
      subtitle: 'Coordinate Geometry · Module 6 · Calculus & Slope Form',
      formulas: [
        'Point Form at (x1, y1): xx1 + yy1 + g(x + x1) + f(y + y1) + c = 0',
        'Slope Form: y = mx +/- r * sqrt(1 + m^2)',
        'Parametric Tangent: x*cos(theta) + y*sin(theta) = r',
      ],
      notes: [
        '1. Every normal passes through the center (-g, -f) of the circle.',
        '2. Pair of tangents from an external point satisfies SS1 = T^2.',
        '3. Angle between tangents depends on ratio of radius to distance d.',
      ],
      accessGranted: true,
    },
    {
      id: 'file_circle_5',
      name: 'circle -5.pdf',
      title: 'Circle Lecture 05: Intercepts on Coordinate Axes',
      subtitle: 'Coordinate Geometry · Module 5 · Intercept Analysis',
      formulas: [
        'X-axis Intercept Length = 2 * sqrt(g^2 - c)',
        'Y-axis Intercept Length = 2 * sqrt(f^2 - c)',
        'Circle Touching X-axis: g^2 = c',
      ],
      notes: [
        '1. If g^2 < c, the circle neither touches nor intersects the x-axis.',
        '2. A circle touching both axes in Quadrant I has center (r, r).',
        '3. Diametric form: (x - x1)(x - x2) + (y - y1)(y - y2) = 0.',
      ],
      accessGranted: true,
    },
    {
      id: 'file_circle_4',
      name: 'circle-4.pdf',
      title: 'Circle Lecture 04: General Equation & Center',
      subtitle: 'Coordinate Geometry · Module 4 · Foundations',
      formulas: [
        'General Form: x^2 + y^2 + 2gx + 2fy + c = 0',
        'Center: (-g, -f)   Radius: sqrt(g^2 + f^2 - c)',
        'Standard Form: (x - h)^2 + (y - k)^2 = r^2',
      ],
      notes: [
        '1. Coefficients of x^2 and y^2 must be equal and non-zero.',
        '2. Coefficient of xy term must be zero for a circle.',
        '3. Real circle requires g^2 + f^2 - c > 0.',
      ],
      accessGranted: false, // Demonstrates selective access control out of the box
    },
  ];

  for (let i = 0; i < circleSpecs.length; i++) {
    const spec = circleSpecs[i];
    const bytes = await createMathPdfBuffer(
      spec.title,
      spec.subtitle,
      spec.formulas,
      spec.notes,
      true
    );
    const ab: ArrayBuffer = bytes.slice().buffer;
    await putPdfBlob(spec.id, ab);
    const fileItem: NoteFileItem = {
      id: spec.id,
      folderId: 'folder_circle',
      name: spec.name,
      sizeBytes: ab.byteLength,
      pageCount: 2,
      accessGranted: spec.accessGranted,
      offlineCached: true,
      tags: ['Maths', 'Circle'],
      dateLabel,
      createdAtMs: now - (i + 1) * 1000,
      updatedAtMs: now - (i + 1) * 1000,
      synced: false,
      cloudChunksSynced: false,
    };
    await putFile(fileItem);
  }

  const lineSpecs = [
    {
      id: 'file_lines_1',
      name: 'slope-intercept.pdf',
      title: 'Straight Lines 01: Slope & Intercept Forms',
      subtitle: 'Coordinate Geometry · Linear Equations',
      formulas: [
        'Slope-Intercept Form: y = mx + c',
        'Intercept Form: x/a + y/b = 1',
        'Angle Between Lines: tan(theta) = |(m1 - m2) / (1 + m1*m2)|',
      ],
      notes: [
        '1. Parallel lines share identical slopes (m1 = m2).',
        '2. Perpendicular lines satisfy m1 * m2 = -1.',
        '3. Distance between parallel lines: |c1 - c2| / sqrt(a^2 + b^2).',
      ],
    },
    {
      id: 'file_lines_2',
      name: 'normal-form.pdf',
      title: 'Straight Lines 02: Normal & Parametric Forms',
      subtitle: 'Coordinate Geometry · Distance & Foot of Perpendicular',
      formulas: [
        'Normal Form: x*cos(alpha) + y*sin(alpha) = p',
        'Perpendicular Distance: |ax1 + by1 + c| / sqrt(a^2 + b^2)',
        'Parametric Form: (x - x1)/cos(theta) = (y - y1)/sin(theta) = r',
      ],
      notes: [
        '1. Always keep p > 0 when converting ax + by + c = 0 to normal form.',
        '2. Parametric form locates points at signed distance r along the line.',
        '3. Concurrent lines satisfy determinant condition = 0.',
      ],
    },
  ];

  for (let i = 0; i < lineSpecs.length; i++) {
    const spec = lineSpecs[i];
    const bytes = await createMathPdfBuffer(
      spec.title,
      spec.subtitle,
      spec.formulas,
      spec.notes,
      false
    );
    const ab: ArrayBuffer = bytes.slice().buffer;
    await putPdfBlob(spec.id, ab);
    const fileItem: NoteFileItem = {
      id: spec.id,
      folderId: 'folder_straight_lines',
      name: spec.name,
      sizeBytes: ab.byteLength,
      pageCount: 2,
      accessGranted: true,
      offlineCached: true,
      tags: ['Maths', 'Lines'],
      dateLabel,
      createdAtMs: now - (i + 10) * 1000,
      updatedAtMs: now - (i + 10) * 1000,
      synced: false,
      cloudChunksSynced: false,
    };
    await putFile(fileItem);
  }

  await setSetting('seededLocal_v1', true);
}
