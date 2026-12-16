import SwiftUI

/// A figure bending to one side with an arm over its head: the mark StrengthLog puts on warm-up sets, drawn
/// here so a warm-up reads the same in both apps. It draws in the foreground style, on a 24-point grid scaled
/// to its frame.
struct WarmupIcon: View {
    var size: CGFloat = 24

    var body: some View {
        Canvas { context, canvasSize in
            let scale = min(canvasSize.width, canvasSize.height) / 24
            context.scaleBy(x: scale, y: scale)

            var arm = Path()
            arm.move(to: CGPoint(x: 5.2, y: 3.4))
            arm.addLine(to: CGPoint(x: 10.2, y: 3.4))
            arm.addLine(to: CGPoint(x: 14, y: 7.5))
            context.stroke(arm, with: .foreground, style: StrokeStyle(lineWidth: 1.25, lineJoin: .round))

            var leg = Path()
            leg.move(to: CGPoint(x: 15.3, y: 13.9))
            leg.addLine(to: CGPoint(x: 9.5, y: 21.4))
            context.stroke(leg, with: .foreground, style: StrokeStyle(lineWidth: 1.45, lineCap: .round))

            let head = Path(ellipseIn: CGRect(x: 6.15, y: 4.75, width: 3.9, height: 3.9))
            context.fill(head, with: .foreground)

            var figure = Path()
            figure.move(to: CGPoint(x: 10.9, y: 4.45))
            figure.addLine(to: CGPoint(x: 14.1, y: 7.4))
            figure.addQuadCurve(to: CGPoint(x: 17.7, y: 13.5), control: CGPoint(x: 16.2, y: 10.4))
            figure.addLine(to: CGPoint(x: 19.2, y: 16.6))
            figure.addLine(to: CGPoint(x: 19.2, y: 21.5))
            figure.addQuadCurve(to: CGPoint(x: 18.5, y: 22), control: CGPoint(x: 19.2, y: 22))
            figure.addQuadCurve(to: CGPoint(x: 17.8, y: 21.5), control: CGPoint(x: 17.9, y: 22))
            figure.addLine(to: CGPoint(x: 17.1, y: 17.3))
            figure.addLine(to: CGPoint(x: 15.9, y: 14.9))
            figure.addLine(to: CGPoint(x: 13.6, y: 12.9))
            figure.addLine(to: CGPoint(x: 9.1, y: 12.3))
            figure.addQuadCurve(to: CGPoint(x: 8.7, y: 11.5), control: CGPoint(x: 8.6, y: 12))
            figure.addLine(to: CGPoint(x: 9.1, y: 10.9))
            figure.addLine(to: CGPoint(x: 11.25, y: 7.4))
            figure.closeSubpath()
            // The gap under the raised arm, cut out of the body.
            figure.move(to: CGPoint(x: 11.45, y: 9.75))
            figure.addLine(to: CGPoint(x: 12.75, y: 10.6))
            figure.addLine(to: CGPoint(x: 11.05, y: 10.95))
            figure.closeSubpath()
            context.fill(figure, with: .foreground, style: FillStyle(eoFill: true))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
