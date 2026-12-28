using Ferry;
using Xunit;

namespace Ferry.Tests;

public class StartupModeTests
{
    [Theory]
    [InlineData(null, true)]
    [InlineData("1", false)]
    public void ServerConfiguration_UsesLanUnlessLoopbackIsRequested(string? loopbackOnly, bool expectedListenOnLan)
    {
        const string variable = "FERRY_LOOPBACK_ONLY";
        var previous = Environment.GetEnvironmentVariable(variable);
        try
        {
            Environment.SetEnvironmentVariable(variable, loopbackOnly);
            var config = App.CreateServerConfig(12345, "data", "public");
            Assert.Equal(expectedListenOnLan, config.ListenOnLan);
        }
        finally
        {
            Environment.SetEnvironmentVariable(variable, previous);
        }
    }

    [Theory]
    [InlineData(new string[0], true)]
    [InlineData(new[] { "--minimized" }, true)]
    [InlineData(new[] { "--show-window" }, false)]
    [InlineData(new[] { "--SHOW-WINDOW" }, false)]
    public void StartupDefaultsToTrayUnlessWindowRequested(string[] args, bool expected)
    {
        Assert.Equal(expected, App.ShouldStartInTray(args));
    }
}
