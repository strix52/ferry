using System.Drawing;
using Xunit;

namespace Ferry.Tests;

public class TrayIconTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Both_taskbar_marks_ship_inside_the_app(bool lightTaskbar)
    {
        using var stream = TrayIcon.OpenMark(lightTaskbar);
        Assert.NotNull(stream);
        using var icon = new Icon(stream, 16, 16);
        Assert.Equal(16, icon.Width);
    }
}
